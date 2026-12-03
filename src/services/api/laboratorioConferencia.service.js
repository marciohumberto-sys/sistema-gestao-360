import { supabase } from '../../lib/supabase';
import {
    CITOLOGIA_EXAM_CODE,
    LAB_EXAM_CATEGORIES,
    isCitologiaExam,
    matchesExamCategory
} from '../../utils/citologiaHelpers';

const citologiaExamIdsCache = new Map();

const normalizeConferenciaCategory = (categoria) => {
    if (categoria === undefined || categoria === null) return null;
    const normalized = String(categoria).trim().toUpperCase();
    if (normalized === LAB_EXAM_CATEGORIES.GERAIS || normalized === LAB_EXAM_CATEGORIES.CITOLOGIA) {
        return normalized;
    }
    return null;
};

const resolveCitologiaExamIds = async (tenantId = null) => {
    const cacheKey = tenantId ? String(tenantId) : '__rls__';
    const cached = citologiaExamIdsCache.get(cacheKey);
    if (Array.isArray(cached) && cached.length > 0) {
        return cached;
    }

    // Não filtra is_active para considerar também exames CIT históricos desativados
    let query = supabase
        .from('lab_exams')
        .select('id, code, tenant_id')
        .ilike('code', CITOLOGIA_EXAM_CODE);

    if (tenantId) {
        query = query.eq('tenant_id', tenantId);
    }

    const { data, error } = await query;
    if (error) throw error;

    const ids = (data || [])
        .filter(row => isCitologiaExam(row.code))
        .map(row => row.id)
        .filter(Boolean);

    if (ids.length > 0) {
        citologiaExamIdsCache.set(cacheKey, ids);
    }
    return ids;
};

export const laboratorioConferenciaService = {
    formatDateOnly: (dateString) => {
        if (!dateString) return '-';
        const datePart = dateString.split('T')[0];
        const parts = datePart.split('-');
        if (parts.length !== 3) return dateString;
        const [year, month, day] = parts;
        return `${day}/${month}/${year}`;
    },
    getVizinhoConferencia: async (currentPatientCode, direction, statusFilter = 'TODOS', options = {}) => {
        const activeCategory = normalizeConferenciaCategory(options?.categoria);
        const tenantId = options?.tenantId || null;

        let citologiaExamIds = [];
        if (activeCategory) {
            citologiaExamIds = await resolveCitologiaExamIds(tenantId);
            if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA && citologiaExamIds.length === 0) {
                return null;
            }
        }

        const BATCH_SIZE = 20;
        let hasMore = true;
        let referenceCode = currentPatientCode;
        
        while (hasMore) {
            let patQuery = supabase.from('lab_patients').select('id, code');
            
            if (direction === 'next') {
                patQuery = patQuery.lt('code', referenceCode).order('code', { ascending: false }).limit(BATCH_SIZE);
            } else {
                patQuery = patQuery.gt('code', referenceCode).order('code', { ascending: true }).limit(BATCH_SIZE);
            }
            
            const { data: patients, error: patErr } = await patQuery;
            if (patErr) throw patErr;
            
            if (!patients || patients.length === 0) return null;
            
            const patIds = patients.map(p => p.id);
            
            let attQuery = supabase.from('lab_attendances')
                .select('id, protocol_number, patient_id, attendance_date')
                .in('patient_id', patIds);
                
            const { data: attendances, error: attErr } = await attQuery;
            if (attErr) throw attErr;
            
            if (attendances && attendances.length > 0) {
                const attIds = attendances.map(a => a.id);
                
                let resQuery = supabase.from('lab_results')
                    .select('attendance_id, exam_id, status')
                    .in('attendance_id', attIds);

                if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                    resQuery = resQuery.in('exam_id', citologiaExamIds);
                } else if (activeCategory === LAB_EXAM_CATEGORIES.GERAIS && citologiaExamIds.length > 0) {
                    resQuery = resQuery.not('exam_id', 'in', `(${citologiaExamIds.join(',')})`);
                }
                    
                if (statusFilter === 'LIBERADO') {
                    resQuery = resQuery.eq('status', 'LIBERADO');
                } else if (statusFilter === 'TODOS') {
                    resQuery = resQuery.in('status', ['DIGITADO', 'LIBERADO']);
                } else {
                    resQuery = resQuery.eq('status', 'DIGITADO');
                }
                
                const { data: results, error: resErr } = await resQuery;
                if (resErr) throw resErr;
                
                if (results && results.length > 0) {
                    const examIds = [...new Set(results.map(r => r.exam_id))];
                    
                    const { data: exams, error: exErr } = await supabase.from('lab_exams')
                        .select('id, code, requires_conference')
                        .in('id', examIds)
                        .eq('requires_conference', true);
                        
                    if (exErr) throw exErr;
                    
                    const filteredExams = activeCategory
                        ? (exams || []).filter(e => matchesExamCategory(e.code, activeCategory))
                        : (exams || []);

                    if (filteredExams.length > 0) {
                        const validExamIds = new Set(filteredExams.map(e => e.id));
                        
                        for (const pat of patients) {
                            const patAtts = attendances
                                .filter(a => a.patient_id === pat.id)
                                .sort((a, b) => new Date(b.attendance_date || 0) - new Date(a.attendance_date || 0));
                            for (const att of patAtts) {
                                const patResults = results.filter(r => r.attendance_id === att.id);
                                const hasValid = patResults.some(r => validExamIds.has(r.exam_id));
                                if (hasValid) {
                                    return { protocol_number: att.protocol_number, code: pat.code };
                                }
                            }
                        }
                    }
                }
            }
            
            if (patients.length < BATCH_SIZE) {
                hasMore = false;
            } else {
                referenceCode = patients[patients.length - 1].code;
            }
        }
        return null;
    },

    buscarExamesParaConferencia: async (filters = {}) => {
        try {
            const activeCategory = normalizeConferenciaCategory(filters.categoria);
            let citologiaExamIds = [];
            if (activeCategory) {
                citologiaExamIds = await resolveCitologiaExamIds(filters.tenantId || null);
                if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA && citologiaExamIds.length === 0) {
                    const empty = [];
                    empty.totalAttendancesReal = 0;
                    return empty;
                }
            }

            let patients = [];
            let matchedPatientIds = new Set();

            // Passo 1A: Buscar pacientes primeiro se houver filtro
            if (filters.patient || filters.patientCode) {
                let patQuery = supabase.from('lab_patients').select('id, code, full_name, birth_date, sex, cns, cpf');
                if (filters.patient) {
                    patQuery = patQuery.ilike('full_name', `%${filters.patient.trim()}%`);
                }
                if (filters.patientCode) {
                    patQuery = patQuery.eq('code', String(filters.patientCode).trim());
                }
                const { data: patData, error: patError } = await patQuery;
                if (patError) throw patError;
                
                patients = patData || [];
                if (patients.length === 0) {
                    const empty = [];
                    empty.totalAttendancesReal = 0;
                    return empty;
                }
                
                patients.forEach(p => matchedPatientIds.add(p.id));
            }

            // Passo 1B: Filtrar atendimentos com inner join no lab_results e lab_patients
            const statusFilter = filters.status;
            let selectStr = 'id, protocol_number, patient_id, attendance_date, requesting_doctor, delivery_location, agreement, attendance_origin, lab_results!inner(status, exam_id), lab_patients!inner(code)';
            
            // Query para contar o total real (independente do limite de 1000 registros do PostgREST)
            let countQuery = supabase.from('lab_attendances').select('id, lab_results!inner(status, exam_id), lab_patients!inner(code)', { count: 'exact', head: true });
            
            let attendancesQuery = supabase.from('lab_attendances').select(selectStr);
            
            if (filters.protocol) {
                attendancesQuery = attendancesQuery.ilike('protocol_number', `%${filters.protocol}%`);
                countQuery = countQuery.ilike('protocol_number', `%${filters.protocol}%`);
            }
            if (filters.date) {
                attendancesQuery = attendancesQuery.gte('attendance_date', `${filters.date}T00:00:00Z`).lte('attendance_date', `${filters.date}T23:59:59Z`);
                countQuery = countQuery.gte('attendance_date', `${filters.date}T00:00:00Z`).lte('attendance_date', `${filters.date}T23:59:59Z`);
            }
            if (filters.attendance_origin) {
                attendancesQuery = attendancesQuery.eq('attendance_origin', filters.attendance_origin);
                countQuery = countQuery.eq('attendance_origin', filters.attendance_origin);
            }
            if (matchedPatientIds.size > 0) {
                attendancesQuery = attendancesQuery.in('patient_id', Array.from(matchedPatientIds));
                countQuery = countQuery.in('patient_id', Array.from(matchedPatientIds));
            }

            // Aplicar o filtro de categoria diretamente no inner join de lab_results antes dos limites do banco
            if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                attendancesQuery = attendancesQuery.in('lab_results.exam_id', citologiaExamIds);
                countQuery = countQuery.in('lab_results.exam_id', citologiaExamIds);
            } else if (activeCategory === LAB_EXAM_CATEGORIES.GERAIS && citologiaExamIds.length > 0) {
                attendancesQuery = attendancesQuery.not('lab_results.exam_id', 'in', `(${citologiaExamIds.join(',')})`);
                countQuery = countQuery.not('lab_results.exam_id', 'in', `(${citologiaExamIds.join(',')})`);
            }

            // Aplicar o filtro de status diretamente na raiz
            if (statusFilter === 'LIBERADO') {
                attendancesQuery = attendancesQuery.eq('lab_results.status', 'LIBERADO');
                countQuery = countQuery.eq('lab_results.status', 'LIBERADO');
            } else if (statusFilter === 'TODOS') {
                attendancesQuery = attendancesQuery.in('lab_results.status', ['DIGITADO', 'LIBERADO']);
                countQuery = countQuery.in('lab_results.status', ['DIGITADO', 'LIBERADO']);
            } else {
                attendancesQuery = attendancesQuery.eq('lab_results.status', 'DIGITADO');
                countQuery = countQuery.eq('lab_results.status', 'DIGITADO');
            }
            
            // Garantir ordenação decrescente por código no banco antes de qualquer limite de paginação (1000)
            attendancesQuery = attendancesQuery.order('lab_patients(code)', { ascending: false });
            
            const [attRes, countRes] = await Promise.all([attendancesQuery, countQuery]);
            if (attRes.error) throw attRes.error;
            
            const attendances = attRes.data;
            const totalAttendances = countRes.count || 0;
            if (!attendances || attendances.length === 0) {
                const empty = [];
                empty.totalAttendancesReal = 0;
                return empty;
            }
            
            let filteredAttendances = attendances;

            // Passo 1C: Buscar pacientes caso não tenham sido buscados no passo 1A
            if (matchedPatientIds.size === 0) {
                const uniquePatIds = [...new Set(attendances.map(a => a.patient_id).filter(Boolean))];
                for (let i = 0; i < uniquePatIds.length; i += 100) {
                    const chunk = uniquePatIds.slice(i, i + 100);
                    const { data: patData, error: patError } = await supabase
                        .from('lab_patients')
                        .select('id, code, full_name, birth_date, sex, cns, cpf')
                        .in('id', chunk);
                    if (patError) throw patError;
                    if (patData) patients = patients.concat(patData);
                }
            }
            if (filteredAttendances.length === 0) {
                const empty = [];
                empty.totalAttendancesReal = 0;
                return empty;
            }

            const attIds = filteredAttendances.map(a => a.id);

            // Passo 2: Buscar resultados (exames) com status e categoria filtrados
            
            let results = [];
            for (let i = 0; i < attIds.length; i += 100) {
                const chunk = attIds.slice(i, i + 100);
                let query = supabase
                    .from('lab_results')
                    .select('id, attendance_id, exam_id, status, created_at, checked_by, released_by, responsible_name')
                    .in('attendance_id', chunk);

                if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                    query = query.in('exam_id', citologiaExamIds);
                } else if (activeCategory === LAB_EXAM_CATEGORIES.GERAIS && citologiaExamIds.length > 0) {
                    query = query.not('exam_id', 'in', `(${citologiaExamIds.join(',')})`);
                }

                // Filtro de status
                if (statusFilter === 'LIBERADO') {
                    query = query.eq('status', 'LIBERADO');
                } else if (statusFilter === 'TODOS') {
                    query = query.in('status', ['DIGITADO', 'LIBERADO']);
                } else {
                    // Padrão: Apenas DIGITADOS na Conferência
                    query = query.eq('status', 'DIGITADO');
                }


                const { data: resData, error: resError } = await query;
                if (resError) throw resError;
                if (resData) results = results.concat(resData);
            }
            
            if (results.length === 0) {
                const empty = [];
                empty.totalAttendancesReal = 0;
                return empty;
            }

            // Passo 3: Buscar exames correspondentes
            const examIds = [...new Set(results.map(r => r.exam_id))];
            let exams = [];
            for (let i = 0; i < examIds.length; i += 100) {
                const chunk = examIds.slice(i, i + 100);
                const { data: exData, error: exError } = await supabase
                    .from('lab_exams')
                    .select('id, code, name, material, method, requires_conference')
                    .in('id', chunk);
                if (exError) throw exError;
                if (exData) exams = exams.concat(exData);
            }

            // Exige conferência + filtro defensivo por código da categoria ativa
            exams = exams.filter(e => {
                if (e.requires_conference !== true) return false;
                if (activeCategory) {
                    return matchesExamCategory(e.code, activeCategory);
                }
                return true;
            });

            const validExamIds = exams.map(e => e.id);
            results = results.filter(r => validExamIds.includes(r.exam_id));

            if (results.length === 0) {
                const empty = [];
                empty.totalAttendancesReal = 0;
                return empty;
            }

            // Passo 4: Mapeamento final da fila de exames
            const patientMap = {};
            patients.forEach(p => patientMap[p.id] = p);
            
            const attendanceMap = {};
            filteredAttendances.forEach(a => attendanceMap[a.id] = a);
            
            const examMap = {};
            exams.forEach(e => examMap[e.id] = e);

            const fila = results.map(r => {
                const att = attendanceMap[r.attendance_id];
                const pat = patientMap[att?.patient_id];
                const ex = examMap[r.exam_id];

                if (!att || !pat || !ex) return null;

                let idade = '';
                if (pat.birth_date) {
                    const diff_ms = Date.now() - new Date(pat.birth_date).getTime();
                    const age_dt = new Date(diff_ms);
                    idade = Math.abs(age_dt.getUTCFullYear() - 1970) + ' anos';
                }

                return {
                    id: r.id, 
                    protocolo: att.protocol_number,
                    pacienteCode: pat.code,
                    pacienteNome: pat.full_name,
                    pacienteIdade: idade,
                    pacienteSexo: pat.sex === 'F' ? 'Feminino' : pat.sex === 'M' ? 'Masculino' : pat.sex,
                    pacienteDataNasc: pat.birth_date || null,
                    pacienteSexoRaw: pat.sex || null,
                    pacienteCns: pat.cns || null,
                    pacienteCpf: pat.cpf || null,
                    convenio: att.agreement,
                    local_entrega: att.delivery_location,
                    medico: att.requesting_doctor,
                    attendance_origin: att.attendance_origin,
                    exameId: ex.id,
                    exameCodigo: ex.code,
                    exameNome: ex.name,
                    exameMaterial: ex.material,
                    exameMetodo: ex.method,
                    dataAtendimento: laboratorioConferenciaService.formatDateOnly(att.attendance_date),
                    status: r.status,
                    checked_by: r.checked_by,
                    released_by: r.released_by,
                    responsible_name: r.responsible_name,
                    parametros: 0
                };
            }).filter(Boolean);

            // Fetch parameter counts
            const resultIds = fila.map(f => f.id);
            if(resultIds.length > 0) {
                 const { data: valData } = await supabase.from('lab_result_values').select('result_id').in('result_id', resultIds);
                 if(valData) {
                      const counts = {};
                      valData.forEach(v => { counts[v.result_id] = (counts[v.result_id] || 0) + 1; });
                      fila.forEach(f => { f.parametros = counts[f.id] || 0; });
                 }
            }

            fila.sort((a, b) => {
                const codeA = parseInt(a.pacienteCode, 10) || 0;
                const codeB = parseInt(b.pacienteCode, 10) || 0;
                return codeB - codeA;
            });

            const distinctAttendancesInFila = new Set(fila.map(f => f.protocolo)).size;
            fila.totalAttendancesReal = attendances.length >= 1000
                ? Math.max(totalAttendances, distinctAttendancesInFila)
                : distinctAttendancesInFila;

            return fila;
        } catch (error) {
            console.error('Erro ao buscar exames para conferência:', error);
            throw error;
        }
    },

    carregarDetalhesResultado: async (resultId) => {
        try {
            const { data: values, error } = await supabase
                .from('lab_result_values')
                .select('*')
                .eq('result_id', resultId)
                .order('display_order', { ascending: true });
                
            if (error) throw error;
            return values || [];
        } catch (error) {
            console.error('Erro ao carregar detalhes do resultado:', error);
            throw error;
        }
    },

    confirmarConferencia: async (resultId) => {
        try {
            const { data: sessionData } = await supabase.auth.getSession();
            const session = sessionData?.session;

            if (!session || !session.user) {
                throw new Error('Sessão expirada. Faça login novamente.');
            }

            const userId = session.user.id;

            // Nome completo real do usuário autenticado (gravado via manage-user em user_metadata.name)
            const meta = session.user.user_metadata || {};
            const professionalName = (meta.full_name || meta.name || '').trim();

            if (!professionalName) {
                throw new Error('Não foi possível confirmar o exame. O nome completo do biomédico não foi localizado.');
            }

            // Buscar tenant_id do lab_result para garantir o vínculo correto
            const { data: resultRow, error: resultErr } = await supabase
                .from('lab_results')
                .select('id, tenant_id')
                .eq('id', resultId)
                .single();

            if (resultErr || !resultRow) {
                throw new Error('Resultado não encontrado.');
            }

            const tenantId = resultRow.tenant_id;

            // Buscar vínculo profissional no mesmo tenant do resultado
            const { data: link, error: linkErr } = await supabase
                .from('user_tenants')
                .select('role, crbm, signature_path')
                .eq('user_id', userId)
                .eq('tenant_id', tenantId)
                .eq('is_active', true)
                .maybeSingle();

            if (linkErr || !link) {
                throw new Error('Somente um biomédico cadastrado pode confirmar resultados laboratoriais.');
            }

            if (link.role !== 'BIOMEDICO') {
                throw new Error('Somente um biomédico cadastrado pode confirmar resultados laboratoriais.');
            }

            if (!link.crbm || link.crbm.trim() === '') {
                throw new Error('Não foi possível confirmar o exame. O CRBM do biomédico não está cadastrado.');
            }

            if (!link.signature_path) {
                throw new Error('Não foi possível confirmar o exame. A assinatura do biomédico não está cadastrada.');
            }

            // Update único e atômico — status + snapshot profissional e liberação direta
            const now = new Date().toISOString();
            const updateData = {
                status: 'LIBERADO',
                checked_by: userId,
                checked_at: now,
                released_by: userId,
                released_at: now,
                responsible_name: professionalName,
                responsible_crbm: link.crbm.trim(),
                responsible_signature_path: link.signature_path,
                updated_at: now
            };

            const { data, error } = await supabase
                .from('lab_results')
                .update(updateData)
                .eq('id', resultId)
                .select()
                .single();

            if (error) throw error;
            return data;
        } catch (error) {
            console.error('Erro ao confirmar conferência:', error);
            throw error;
        }
    },
    
    devolverExame: async (resultId, motivo) => {
        try {
            const { data: curr, error: errCurr } = await supabase
                .from('lab_results')
                .select('general_observation')
                .eq('id', resultId)
                .single();
                
            if (errCurr) throw errCurr;
            
            let obs = curr.general_observation || '';
            if (motivo) {
                const prefix = obs ? obs + '\n\n' : '';
                obs = prefix + '[Devolvido para correção]: ' + motivo;
            }

            const { data, error } = await supabase
                .from('lab_results')
                .update({ 
                    status: 'PENDENTE',
                    general_observation: obs,
                    updated_at: new Date().toISOString()
                })
                .eq('id', resultId)
                .select()
                .single();

            if (error) throw error;
            return data;
        } catch (error) {
            console.error('Erro ao devolver exame:', error);
            throw error;
        }
    },
    
    cancelarExame: async (resultId) => {
        try {
            const { data, error } = await supabase
                .from('lab_results')
                .update({ 
                    status: 'CANCELADO',
                    updated_at: new Date().toISOString()
                })
                .eq('id', resultId)
                .select()
                .single();

            if (error) throw error;
            return data;
        } catch (error) {
            console.error('Erro ao cancelar exame:', error);
            throw error;
        }
    }
};
