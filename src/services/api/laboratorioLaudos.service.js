import { supabase } from '../../lib/supabase';
import {
    CITOLOGIA_EXAM_CODE,
    LAB_EXAM_CATEGORIES,
    isCitologiaExam,
    matchesExamCategory
} from '../../utils/citologiaHelpers';

const citologiaExamIdsCache = new Map();
const RECOLETA_ENABLED = import.meta.env.VITE_LAB_RECOLETA_ENABLED === 'true';
// A mesma FK explícita usada na Etapa 11: ler versão e data da nova amostra
// na mesma consulta, sem misturar snapshots separados do protocolo.
const REPORT_COLLECTION_RELATION = 'coleta:lab_attendance_exams!lab_results_attendance_exam_fk(id,attendance_id,exam_id,collection_date,collection_time)';
const linkedReportCollection = row => Array.isArray(row?.coleta) ? row.coleta[0] : row?.coleta;
const withReportCollection = fields => RECOLETA_ENABLED ? `${fields}, ${REPORT_COLLECTION_RELATION}` : fields;

function assertRecoletaCollection(exam, result) {
    if (!exam || exam.id !== result.attendance_exam_id || exam.exam_id !== result.exam_id ||
        exam.attendance_id !== result.attendance_id ||
        !exam.collection_date || !exam.collection_time) {
        throw new Error('Data/hora ou vínculo da nova coleta indisponível. Atualize a pesquisa.');
    }
}

const normalizeLaudosCategory = (categoria) => {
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

const normalizeDocumentValue = (value) => {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
};

const sanitizePostgrestFilterText = (value) => {
    return String(value || '')
        .trim()
        .replace(/[,()"\\%_*]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
};

const formatCpfWithMask = (digits11) => {
    if (!/^\d{11}$/.test(digits11)) return '';
    return digits11.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
};

// Referência operacional: compara ano e sequência sem perder zeros à esquerda.
const parseLaudosProtocol = (value) => {
    const raw = String(value ?? '').trim();
    const match = /^(?:LAB-)?(\d{4})-(\d+)$/i.exec(raw);
    if (match) return { year: match[1], sequence: match[2].replace(/^0+(?=\d)/, '') };
    if (/^\d+$/.test(raw)) return { year: null, sequence: raw.replace(/^0+(?=\d)/, '') };
    return null;
};

// Somente metadados de exames solicitados da própria unidade. Não lê resultados
// pendentes nem os mistura com as linhas reais usadas para emitir laudos.
const buildConsultaPendingExams = (attendances, releasedResults, catalog, category, origin) => {
    const catalogById = new Map(catalog.map(ex => [ex.id, ex]));
    const releasedLinks = new Set(releasedResults
        .filter(r => r.status === 'LIBERADO' && r.attendance_exam_id)
        .map(r => `${r.attendance_id}:${r.attendance_exam_id}:${r.exam_id}`));
    const pendingByAttendance = new Map();

    for (const att of attendances) {
        if (att.attendance_origin !== origin) continue;
        const pending = new Map();
        for (const ae of att.lab_attendance_exams || []) {
            if (!ae.id || !ae.exam_id || !ae.status || ae.status === 'CANCELADO') continue;
            const ex = catalogById.get(ae.exam_id);
            if (!ex?.code || (category && !matchesExamCategory(ex.code, category))) continue;
            if (releasedLinks.has(`${att.id}:${ae.id}:${ae.exam_id}`)) continue;

            pending.set(ae.id, {
                id: `pending:${ae.id}`,
                exameCodigo: ex.code,
                exameNome: ex.name || '',
                examePrintOrder: ex.print_order ?? 999,
                status: 'PENDENTE',
                isLiberado: false,
                isPendente: true,
                printsOnReport: false
            });
        }
        pendingByAttendance.set(att.id, [...pending.values()]);
    }
    return pendingByAttendance;
};

export const laboratorioLaudosService = {
    formatDateOnly: (dateString) => {
        if (!dateString) return '-';
        const datePart = dateString.split('T')[0];
        const parts = datePart.split('-');
        if (parts.length !== 3) return dateString;
        const [year, month, day] = parts;
        return `${day}/${month}/${year}`;
    },

    buscarLaudos: async (filters = {}) => {
        try {
            const activeCategory = normalizeLaudosCategory(filters.categoria);
            const tenantId = filters.tenantId || null;
            const isConsultaUnidade = filters.consultaUnidade === true;
            if (isConsultaUnidade && (!tenantId || !filters.attendance_origin || filters.status !== 'LIBERADO' || !activeCategory)) {
                throw new Error('Escopo da consulta por unidade indisponível.');
            }
            const attendanceExamFields = isConsultaUnidade
                ? 'id, exam_id, collection_date, collection_time, status'
                : 'id, exam_id, collection_date, collection_time';
            const rawProtocol = String(filters.protocol ?? '').trim();
            const protocolReference = parseLaudosProtocol(rawProtocol);
            let citologiaExamIds = [];
            if (activeCategory) {
                citologiaExamIds = await resolveCitologiaExamIds(filters.tenantId || null);
                if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA && citologiaExamIds.length === 0) {
                    return { data: [], hasMore: false };
                }
            }
            const citologiaExamIdSet = new Set(citologiaExamIds);

            // 1. Resolve Patient IDs if needed (evita buscar milhares de pacientes depois)
            let matchedPatientIds = null;
            const rawPatientSearch = typeof filters.patient === 'string' ? filters.patient.trim() : '';
            const rawPatientCode = typeof filters.patientCode === 'string' ? filters.patientCode.trim() : '';

            if (rawPatientSearch || rawPatientCode) {
                let patQuery = supabase.from('lab_patients').select('id, full_name, cpf, rg');
                if (tenantId) patQuery = patQuery.eq('tenant_id', tenantId);
                const normalizedDocSearch = normalizeDocumentValue(rawPatientSearch);
                const sanitizedNameSearch = sanitizePostgrestFilterText(rawPatientSearch);

                if (rawPatientSearch) {
                    const orConditions = [];

                    if (sanitizedNameSearch) {
                        orConditions.push(`full_name.ilike.%${sanitizedNameSearch}%`);
                    }

                    if (normalizedDocSearch) {
                        orConditions.push(`cpf.eq.${normalizedDocSearch}`);
                        orConditions.push(`rg.eq.${normalizedDocSearch}`);

                        if (sanitizedNameSearch && sanitizedNameSearch.toUpperCase() !== normalizedDocSearch) {
                            orConditions.push(`cpf.eq.${sanitizedNameSearch}`);
                            orConditions.push(`rg.eq.${sanitizedNameSearch}`);
                        }

                        if (/^\d{11}$/.test(normalizedDocSearch)) {
                            orConditions.push(`cpf.eq.${formatCpfWithMask(normalizedDocSearch)}`);
                        }

                        if (normalizedDocSearch.length >= 3 && /\d/.test(normalizedDocSearch)) {
                            const wildcardPattern = normalizedDocSearch.split('').join('%');
                            orConditions.push(`cpf.ilike.${wildcardPattern}`);
                            orConditions.push(`rg.ilike.${wildcardPattern}`);
                        }
                    }

                    if (orConditions.length > 0) {
                        patQuery = patQuery.or(orConditions.join(','));
                    }
                }
                if (rawPatientCode) {
                    patQuery = patQuery.ilike('code', `%${rawPatientCode}%`);
                }
                const { data: matched, error: patErr } = await patQuery;
                if (patErr) throw patErr;

                let filteredMatched = matched || [];
                if (rawPatientSearch && filteredMatched.length > 0) {
                    const lowerNameSearch = sanitizedNameSearch.toLowerCase();
                    filteredMatched = filteredMatched.filter((p) => {
                        const nameMatches = lowerNameSearch
                            ? String(p.full_name || '').toLowerCase().includes(lowerNameSearch)
                            : false;
                        const docMatches = normalizedDocSearch
                            ? normalizeDocumentValue(p.cpf) === normalizedDocSearch ||
                              normalizeDocumentValue(p.rg) === normalizedDocSearch
                            : false;
                        return nameMatches || docMatches;
                    });
                }

                if (filteredMatched.length === 0) return { data: [], hasMore: false };
                matchedPatientIds = filteredMatched.map(p => p.id);
            }

            // ETAPA A: Descobrir até 50 attendance_id distintos que possuam resultados compatíveis
            const MAX_ATTENDANCES = 50;
            const PAGE = typeof filters.page === 'number' ? filters.page : 0;
            const TARGET_COUNT = (PAGE + 1) * MAX_ATTENDANCES;
            const FETCH_SIZE = 200;
            
            let attendanceIds = [];
            let allAttendancesData = [];
            
            let hasMore = true;
            let currentOffset = 0;
            const statusFilter = filters.status;
            
            while (hasMore && attendanceIds.length < TARGET_COUNT) {
                let attendancesQuery;
                if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                    attendancesQuery = supabase
                        .from('lab_attendances')
                        .select(`id, protocol_number, patient_id, attendance_date, attendance_time, created_at, requesting_doctor, delivery_location, agreement, attendance_origin, lab_attendance_exams!inner(${attendanceExamFields})`)
                        .in('lab_attendance_exams.exam_id', citologiaExamIds);
                } else if (activeCategory === LAB_EXAM_CATEGORIES.GERAIS && citologiaExamIds.length > 0) {
                    attendancesQuery = supabase
                        .from('lab_attendances')
                        .select(`id, protocol_number, patient_id, attendance_date, attendance_time, created_at, requesting_doctor, delivery_location, agreement, attendance_origin, lab_attendance_exams!inner(${attendanceExamFields})`)
                        .not('lab_attendance_exams.exam_id', 'in', `(${citologiaExamIds.join(',')})`);
                } else {
                    attendancesQuery = supabase
                        .from('lab_attendances')
                        .select(`id, protocol_number, patient_id, attendance_date, attendance_time, created_at, requesting_doctor, delivery_location, agreement, attendance_origin, lab_attendance_exams(${attendanceExamFields})`);
                }
                
                if (matchedPatientIds) {
                    attendancesQuery = attendancesQuery.in('patient_id', matchedPatientIds);
                }
                if (tenantId) attendancesQuery = attendancesQuery.eq('tenant_id', tenantId);
                if (protocolReference) {
                    const { year, sequence } = protocolReference;
                    // Pré-filtro no banco; a comparação numérica exata abaixo elimina sufixos maiores.
                    if (year) {
                        attendancesQuery = attendancesQuery.or(`protocol_number.ilike.LAB-${year}-%${sequence},protocol_number.ilike.${year}-%${sequence}`);
                    } else {
                        attendancesQuery = attendancesQuery.ilike('protocol_number', `%-%${sequence}`);
                    }
                } else if (rawProtocol) {
                    attendancesQuery = attendancesQuery.eq('protocol_number', rawProtocol);
                }
                if (filters.date) {
                    attendancesQuery = attendancesQuery.gte('attendance_date', `${filters.date}T00:00:00Z`)
                                                       .lte('attendance_date', `${filters.date}T23:59:59Z`);
                }
                if (filters.attendance_origin) {
                    attendancesQuery = attendancesQuery.eq('attendance_origin', filters.attendance_origin);
                }
                
                attendancesQuery = attendancesQuery
                    .order('attendance_date', { ascending: false })
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(currentOffset, currentOffset + FETCH_SIZE - 1);
                    
                const { data: rawAttendancesChunk, error: attError } = await attendancesQuery;
                if (attError) throw attError;
                
                if (!rawAttendancesChunk || rawAttendancesChunk.length === 0) {
                    hasMore = false;
                    break;
                }
                
                const attendancesChunk = protocolReference
                    ? rawAttendancesChunk.filter(a => {
                        const parsed = parseLaudosProtocol(a.protocol_number);
                        return parsed?.year != null && parsed.sequence === protocolReference.sequence &&
                            (!protocolReference.year || parsed.year === protocolReference.year);
                    })
                    : rawAttendancesChunk;
                if (attendancesChunk.length === 0) {
                    if (rawAttendancesChunk.length < FETCH_SIZE) hasMore = false;
                    else currentOffset += FETCH_SIZE;
                    continue;
                }
                const chunkAttIds = attendancesChunk.map(a => a.id);
                
                let query = supabase.from('lab_results').select('id, attendance_id, exam_id, status').in('attendance_id', chunkAttIds);
                if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                    query = query.in('exam_id', citologiaExamIds);
                }
                if (statusFilter === 'LIBERADO') {
                    query = query.eq('status', 'LIBERADO');
                } else {
                    query = query.in('status', ['DIGITADO', 'CONFERIDO', 'LIBERADO']);
                }

                const { data: resData, error: resError } = await query;
                if (resError) throw resError;
                
                if (resData && resData.length > 0) {
                    const examIdsChunk = [...new Set(resData.map(r => r.exam_id))];
                    const { data: exData, error: exError } = await supabase.from('lab_exams').select('id, code, name, requires_conference').in('id', examIdsChunk);
                    if (exError) throw exError;
                    
                    let validExams = exData || [];
                    if (activeCategory) {
                        validExams = validExams.filter(e => matchesExamCategory(e.code, activeCategory));
                    }
                    if (filters.exam) {
                        const searchExam = filters.exam.toLowerCase();
                        validExams = validExams.filter(e => (e.code && e.code.toLowerCase().includes(searchExam)) || (e.name && e.name.toLowerCase().includes(searchExam)));
                    }
                    
                    const validExamIds = validExams.map(e => e.id);
                    const validResults = resData.filter(r => {
                        if (!validExamIds.includes(r.exam_id)) return false;
                        const ex = validExams.find(e => e.id === r.exam_id);
                        if (!ex) return false;
                        if (statusFilter === 'LIBERADO') return r.status === 'LIBERADO';
                        if (statusFilter === 'AGUARDANDO') {
                            if (r.status === 'CONFERIDO') return true;
                            if (r.status === 'DIGITADO' && ex.requires_conference === false) return true;
                            return false;
                        }
                        if (statusFilter === 'TODOS' || !statusFilter) {
                            if (r.status === 'LIBERADO') return true;
                            if (r.status === 'CONFERIDO') return true;
                            if (r.status === 'DIGITADO' && ex.requires_conference === false) return true;
                            return false;
                        }
                        return true;
                    });
                    
                    const distinctValidAttIds = [...new Set(validResults.map(r => r.attendance_id))];
                    
                    for (const a of attendancesChunk) {
                        if (distinctValidAttIds.includes(a.id) && !attendanceIds.includes(a.id)) {
                            if (attendanceIds.length < TARGET_COUNT) {
                                attendanceIds.push(a.id);
                                allAttendancesData.push(a);
                            } else {
                                break;
                            }
                        }
                    }
                }
                
                if (rawAttendancesChunk.length < FETCH_SIZE) {
                    hasMore = false;
                } else {
                    currentOffset += FETCH_SIZE;
                }
            }
            
            if (attendanceIds.length === 0) return { data: [], hasMore: false };

            // ETAPA B: Carregar resultados dos 50 atendimentos descobertos e prosseguir normalmente
            const startIndex = PAGE * MAX_ATTENDANCES;
            const attIds = attendanceIds.slice(startIndex, TARGET_COUNT);
            let filteredAttendances = allAttendancesData.slice(startIndex, TARGET_COUNT);
            
            if (attIds.length === 0) return { data: [], hasMore: false };
            
            let results = [];
            for (let i = 0; i < attIds.length; i += 100) {
                const chunk = attIds.slice(i, i + 100);
                let query = supabase
                    .from('lab_results')
                    .select(withReportCollection('id, attendance_id, attendance_exam_id, exam_id, status, collection_version, created_at, general_observation, typed_at, checked_at, released_at, responsible_name, responsible_crbm, responsible_signature_path, last_printed_at, last_downloaded_at, analyzer_name'))
                    .in('attendance_id', chunk);

                if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                    query = query.in('exam_id', citologiaExamIds);
                }

                if (statusFilter === 'LIBERADO') {
                    query = query.eq('status', 'LIBERADO');
                } else {
                    query = query.in('status', ['DIGITADO', 'CONFERIDO', 'LIBERADO']);
                }

                const { data: resData, error: resError } = await query;
                if (resError) throw resError;
                if (resData) results = results.concat(resData);
            }
            
            if (results.length === 0) return { data: [], hasMore: false };

            // Reaproveita os exames solicitados já retornados na busca paginada.
            // O catálogo acrescenta apenas identificação/ordem dos exames pendentes.
            const consultaExamIds = isConsultaUnidade
                ? filteredAttendances
                    .filter(a => a.attendance_origin === filters.attendance_origin)
                    .flatMap(a => (a.lab_attendance_exams || [])
                        .filter(ae => ae.id && ae.exam_id && ae.status && ae.status !== 'CANCELADO')
                        .map(ae => ae.exam_id))
                : [];
            const examIds = [...new Set([...results.map(r => r.exam_id), ...consultaExamIds])];
            let exams = [];
            for (let i = 0; i < examIds.length; i += 100) {
                const chunk = examIds.slice(i, i + 100);
                const { data: exData, error: exError } = await supabase
                    .from('lab_exams')
                    .select('id, code, name, material, method, analyzer_name, requires_conference, print_order, prints_on_report')
                    .in('id', chunk);
                if (exError) throw exError;
                if (exData) exams = exams.concat(exData);
            }

            const consultaPendingByAttendance = isConsultaUnidade
                ? buildConsultaPendingExams(filteredAttendances, results, exams, activeCategory, filters.attendance_origin)
                : null;

            if (activeCategory) {
                exams = exams.filter(e => matchesExamCategory(e.code, activeCategory));
            }

            if (filters.exam) {
                const searchExam = filters.exam.toLowerCase();
                exams = exams.filter(e => (e.code && e.code.toLowerCase().includes(searchExam)) || (e.name && e.name.toLowerCase().includes(searchExam)));
            }

            const validExamIds = exams.map(e => e.id);
            results = results.filter(r => {
                if (!validExamIds.includes(r.exam_id)) return false;
                
                const ex = exams.find(e => e.id === r.exam_id);
                if (!ex) return false;

                if (statusFilter === 'LIBERADO') {
                    return r.status === 'LIBERADO';
                }

                if (statusFilter === 'AGUARDANDO') {
                    if (r.status === 'CONFERIDO') return true;
                    if (r.status === 'DIGITADO' && ex.requires_conference === false) return true;
                    return false;
                }

                if (statusFilter === 'TODOS' || !statusFilter) {
                    if (r.status === 'LIBERADO') return true;
                    if (r.status === 'CONFERIDO') return true;
                    if (r.status === 'DIGITADO' && ex.requires_conference === false) return true;
                    return false;
                }

                return true;
            });

            if (results.length === 0) return { data: [], hasMore: false };

            const attendancePatientIds = [...new Set(filteredAttendances.map(a => a.patient_id))];
            const { data: patients, error: patError } = await supabase
                .from('lab_patients')
                .select('id, code, full_name, birth_date, sex, cns, cpf, rg')
                .in('id', attendancePatientIds);
            if (patError) throw patError;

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

                const categoryAttExams = (att.lab_attendance_exams || []).filter(ae => {
                    if (!activeCategory) return true;
                    if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                        return citologiaExamIdSet.has(ae.exam_id);
                    }
                    if (activeCategory === LAB_EXAM_CATEGORIES.GERAIS) {
                        return Boolean(ae.exam_id) && !citologiaExamIdSet.has(ae.exam_id);
                    }
                    return true;
                });
                const linkedAttExam = r.attendance_exam_id
                    ? categoryAttExams.find(ae => ae.id === r.attendance_exam_id)
                    : null;
                if (RECOLETA_ENABLED && (!Number.isInteger(r.collection_version) || r.collection_version < 0)) {
                    throw new Error('Versão da coleta indisponível. Atualize a pesquisa.');
                }
                const isRecoletado = RECOLETA_ENABLED && r.collection_version > 0;
                const attExam = isRecoletado ? linkedReportCollection(r)
                    : (linkedAttExam || categoryAttExams.find(ae => ae.exam_id === r.exam_id));
                if (isRecoletado) assertRecoletaCollection(attExam, r);

                let idade = '';
                if (pat.birth_date) {
                    const diff_ms = Date.now() - new Date(pat.birth_date).getTime();
                    const age_dt = new Date(diff_ms);
                    idade = Math.abs(age_dt.getUTCFullYear() - 1970) + ' anos';
                }

                return {
                    id: r.id, 
                    result_id: r.id,
                    resultId: r.id,
                    attendance_exam_id: r.attendance_exam_id,
                    patient_id: pat.id,
                    attendance_id: att.id,
                    attendanceId: att.id,
                    protocolo: att.protocol_number,
                    pacienteCodigo: pat.code,
                    pacienteNome: pat.full_name,
                    pacienteIdade: idade,
                    pacienteDataNascimento: laboratorioLaudosService.formatDateOnly(pat.birth_date),
                    pacienteSexo: pat.sex === 'F' ? 'Feminino' : pat.sex === 'M' ? 'Masculino' : pat.sex,
                    pacienteCns: pat.cns,
                    pacienteCpf: pat.cpf,
                    pacienteRg: pat.rg,
                    convenio: att.agreement,
                    local_entrega: att.delivery_location,
                    medico: att.requesting_doctor,
                    attendance_origin: att.attendance_origin,
                    totalExams: categoryAttExams.length || 0,
                    ...(isConsultaUnidade ? {
                        consultaPendingExams: consultaPendingByAttendance.get(att.id) || []
                    } : {}),
                    exameId: ex.id,
                    exameCodigo: ex.code,
                    exameNome: ex.name,
                    exameMaterial: ex.material,
                    exameMetodo: ex.method,
                    exameAnalisador: r.analyzer_name || ex.analyzer_name || null,
                    // campos de ordenação e seleção de impressão
                    examePrintOrder: ex.print_order ?? 999,
                    printsOnReport: ex.prints_on_report !== false,
                    dataAtendimento: laboratorioLaudosService.formatDateOnly(att.attendance_date),
                    dataAtendimentoRaw: att.attendance_date,
                    attendance_date: att.attendance_date,
                    attendance_time: att.attendance_time,
                    attendance_created_at: att.created_at,
                    created_at: att.created_at,
                    exam_collection_date: attExam?.collection_date || null,
                    collection_date: attExam?.collection_date || att.attendance_date || null,
                    collection_time: attExam?.collection_time || att.attendance_time || null,
                    status: r.status,
                    collection_version: r.collection_version,
                    observacaoGeral: r.general_observation,
                    result_created_at: r.created_at,
                    typed_at: r.typed_at,
                    checked_at: r.checked_at,
                    released_at: r.released_at,
                    last_printed_at: r.last_printed_at,
                    last_downloaded_at: r.last_downloaded_at,
                    // snapshot do biomédico responsável pela Conferência
                    responsible_name: r.responsible_name || null,
                    responsible_crbm: r.responsible_crbm || null,
                    responsible_signature_path: r.responsible_signature_path || null,
                    parametros: 0
                };
            }).filter(Boolean);

            const resultIds = fila.map(f => f.id).filter(id => id && typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim()));
            if(resultIds.length > 0) {
                 const { data: valData } = await supabase.from('lab_result_values').select('result_id').in('result_id', resultIds);
                 if(valData) {
                      const counts = {};
                      valData.forEach(v => { counts[v.result_id] = (counts[v.result_id] || 0) + 1; });
                      fila.forEach(f => { f.parametros = counts[f.id] || 0; });
                 }
            }

            const finalHasMore = attendanceIds.length >= TARGET_COUNT;
            return { data: fila, hasMore: finalHasMore };
        } catch (error) {
            console.error('Erro ao buscar laudos:', error);
            throw error;
        }
    },

    // Operações versionadas: nenhum fallback para a versão atual do banco.
    carregarDetalhesLaudoVersionado: async (exam) => {
        const version = exam?.collection_version;
        if (!exam?.id || !Number.isInteger(version) || version < 0) {
            throw new Error('Versão da coleta indisponível. Atualize a pesquisa.');
        }
        const { data, error } = await supabase.from('lab_results')
            .select(withReportCollection('id, attendance_id, attendance_exam_id, exam_id, collection_version, status, released_at, typed_at, checked_at, lab_result_values(*)'))
            .eq('id', exam.id).single();
        if (error) throw error;
        const sameDate = (x, y) => (x == null && y == null) ||
            (x != null && y != null && Date.parse(x) === Date.parse(y));
        if (!data || data.collection_version !== version || data.status !== exam.status ||
            !sameDate(data.released_at, exam.released_at) || !sameDate(data.typed_at, exam.typed_at) ||
            !sameDate(data.checked_at, exam.checked_at)) {
            throw Object.assign(new Error('O laudo foi alterado. Atualize a pesquisa antes de continuar.'), { code: '40001' });
        }
        if (RECOLETA_ENABLED && version > 0) {
            const linked = linkedReportCollection(data);
            assertRecoletaCollection(linked, data);
            if (linked.id !== exam.attendance_exam_id || linked.collection_date !== exam.collection_date ||
                linked.collection_time !== exam.collection_time) {
                throw Object.assign(new Error('A coleta do laudo foi alterada. Atualize a pesquisa.'), { code: '40001' });
            }
        }
        return [...(data.lab_result_values || [])].sort((x, y) => (x.display_order ?? 0) - (y.display_order ?? 0));
    },

    liberarLaudoVersionado: async (resultId, version) => {
        if (!resultId || !Number.isInteger(version) || version < 0) throw new Error('Versão da coleta indisponível. Atualize o exame.');
        const { data, error } = await supabase.rpc('rpc_lab_result_action_versioned', {
            p_result_id: resultId, p_expected_collection_version: version, p_action: 'LIBERAR'
        });
        if (error) throw error;
        return data;
    },

    registrarEmissaoVersionada: async (tenantId, exams, action) => {
        if (!tenantId || !Array.isArray(exams) || !exams.length || !['PRINT', 'DOWNLOAD'].includes(action)) {
            throw new Error('Dados da emissão inválidos.');
        }
        const items = exams.map(ex => {
            if (!ex?.id || !Number.isInteger(ex.collection_version) || ex.collection_version < 0 ||
                ex.status !== 'LIBERADO' || !ex.released_at || !Number.isFinite(Date.parse(ex.released_at))) {
                throw new Error('Laudo não liberado ou versão indisponível. Atualize a pesquisa.');
            }
            return { result_id: ex.id, collection_version: ex.collection_version, released_at: ex.released_at };
        });
        const unique = new Map();
        for (const item of items) {
            const existing = unique.get(item.result_id);
            if (existing && JSON.stringify(existing) !== JSON.stringify(item)) throw new Error('Seleção com versões divergentes. Atualize a pesquisa.');
            unique.set(item.result_id, item);
        }
        const { data, error } = await supabase.rpc('rpc_lab_register_report_emission_versioned', {
            p_tenant_id: tenantId, p_items: [...unique.values()], p_action: action
        });
        if (error) throw error;
        if (!data?.recorded_at || data.count !== unique.size) throw new Error('A emissão não foi confirmada pelo banco.');
        return data.recorded_at;
    },

    registrarAcaoLaudos: async (resultIds, action) => {
        try {
            if (!resultIds || !Array.isArray(resultIds) || resultIds.length === 0) return;
            const validIds = resultIds.filter(id => id && typeof id === 'string');
            if (validIds.length === 0) return;

            const updateData = {};
            if (action === 'PRINT') {
                updateData.last_printed_at = new Date().toISOString();
            } else if (action === 'DOWNLOAD') {
                updateData.last_downloaded_at = new Date().toISOString();
            } else {
                return;
            }

            const { error } = await supabase
                .from('lab_results')
                .update(updateData)
                .in('id', validIds);

            if (error) throw error;
        } catch (error) {
            console.error('Erro ao registrar ação no laudo:', error);
            // não quebrar a tela de impressão
        }
    },

    carregarDetalhesLaudo: async (resultId) => {
        try {
            if (!resultId || typeof resultId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resultId.trim())) {
                return [];
            }

            const { data: values, error } = await supabase
                .from('lab_result_values')
                .select('*')
                .eq('result_id', resultId.trim())
                .order('display_order', { ascending: true });
                
            if (error) throw error;
            return values || [];
        } catch (error) {
            console.error('Erro ao carregar detalhes do laudo:', error);
            throw error;
        }
    },

    carregarDetalhesLaudosLote: async (resultIds) => {
        try {
            if (!resultIds || !Array.isArray(resultIds)) return {};
            const validIds = [...new Set(resultIds.filter(id => id && typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim())).map(id => id.trim()))];
            if (validIds.length === 0) return {};

            const { data: values, error } = await supabase
                .from('lab_result_values')
                .select('*')
                .in('result_id', validIds)
                .order('display_order', { ascending: true });
                
            if (error) throw error;
            
            const grouped = {};
            validIds.forEach(id => {
                grouped[id] = { details: [] };
            });
            
            if (values) {
                values.forEach(val => {
                    if (grouped[val.result_id]) {
                        grouped[val.result_id].details.push(val);
                    }
                });
            }
            
            return grouped;
        } catch (error) {
            console.error('Erro ao carregar detalhes dos laudos em lote:', error);
            throw error;
        }
    },

    liberarLaudo: async (resultId) => {
        try {
            const { data: sessionData } = await supabase.auth.getSession();
            const userId = sessionData?.session?.user?.id || null;

            const updateData = { 
                status: 'LIBERADO',
                released_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            };

            if (userId) {
                updateData.released_by = userId;
            }

            const { data, error } = await supabase
                .from('lab_results')
                .update(updateData)
                .eq('id', resultId)
                .select()
                .single();

            if (error) throw error;
            
            // Verifica status de todos os exames do mesmo atendimento
            const { data: attendanceResults, error: attError } = await supabase
                .from('lab_results')
                .select('status')
                .eq('attendance_id', data.attendance_id);
                
            let allLiberated = false;
            if (!attError && attendanceResults) {
                allLiberated = attendanceResults.every(r => r.status === 'LIBERADO');
            }

            return { ...data, allLiberated };
        } catch (error) {
            console.error('Erro ao liberar laudo:', error);
            throw error;
        }
    },

    /**
     * Gera uma Signed URL temporária (900s) para a assinatura do biomédico
     * no bucket privado 'laboratorio-assinaturas'.
     * Retorna null em caso de erro para não derrubar a renderização do laudo.
     */
    getLaboratorioSignatureSignedUrl: async (signaturePath) => {
        if (!signaturePath) return null;
        try {
            const { data, error } = await supabase.storage
                .from('laboratorio-assinaturas')
                .createSignedUrl(signaturePath, 900);

            if (error) {
                console.error('[Laudos] Erro ao gerar signed URL da assinatura:', error);
                return null;
            }

            return data?.signedUrl || null;
        } catch (err) {
            console.error('[Laudos] Erro inesperado ao gerar signed URL:', err);
            return null;
        }
    },

    buscarHistoricoExame: async (examCode, patientId, currentResultId, currentTimestamp) => {
        try {
            const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            if (!examCode || !patientId || !currentResultId || !currentTimestamp) return [];
            if (typeof patientId !== 'string' || !uuidRegex.test(patientId.trim())) return [];
            if (typeof currentResultId !== 'string' || !uuidRegex.test(currentResultId.trim())) return [];
            
            const currTime = new Date(currentTimestamp).getTime();
            if (isNaN(currTime)) return [];

            // Find attendances for this patient in the same tenant
            const { data: attendances, error: attErr } = await supabase
                .from('lab_attendances')
                .select('id, attendance_date, lab_attendance_exams(id, exam_id, collection_date, collection_time)')
                .eq('patient_id', patientId.trim());
            
            if (attErr) throw attErr;
            if (!attendances || attendances.length === 0) return [];
            
            const attendanceIds = attendances.map(a => a.id).filter(id => id && typeof id === 'string' && uuidRegex.test(id.trim()));
            if (attendanceIds.length === 0) return [];
            
            // Find exam_id for specific examCode
            const { data: exams, error: examErr } = await supabase
                .from('lab_exams')
                .select('id')
                .eq('code', examCode);
            
            if (examErr) throw examErr;
            if (!exams || exams.length === 0) return [];
            const examId = exams[0].id;
            if (!examId || !uuidRegex.test(examId)) return [];
            
            // Find results
            const { data: results, error: resErr } = await supabase
                .from('lab_results')
                .select(withReportCollection('id, attendance_id, attendance_exam_id, exam_id, collection_version, status, checked_at, released_at, typed_at'))
                .in('attendance_id', attendanceIds)
                .eq('exam_id', examId)
                .in('status', ['CONFERIDO', 'LIBERADO'])
                .neq('id', currentResultId.trim());
                
            if (resErr) throw resErr;
            if (!results || results.length === 0) return [];
            
            const resultIds = results.map(r => r.id).filter(id => id && typeof id === 'string' && uuidRegex.test(id.trim()));
            if (resultIds.length === 0) return [];
            
            // Fetch values
            const { data: values, error: valErr } = await supabase
                .from('lab_result_values')
                .select('result_id, value_numeric, value_text')
                .in('result_id', resultIds);
                
            if (valErr) throw valErr;
            
            // Consolidate data
            const historico = results.map(r => {
                const att = attendances.find(a => a.id === r.attendance_id);
                if (RECOLETA_ENABLED && (!Number.isInteger(r.collection_version) || r.collection_version < 0)) return null;
                const isRecoletado = RECOLETA_ENABLED && r.collection_version > 0;
                const attExam = isRecoletado
                    ? linkedReportCollection(r)
                    : att?.lab_attendance_exams?.find(ae => ae.exam_id === examId);
                // Nunca usar a data original/horário genérico para um histórico de nova coleta.
                if (isRecoletado) {
                    try { assertRecoletaCollection(attExam, r); } catch { return null; }
                }
                
                const resultValues = values.filter(v => v.result_id === r.id);
                if (resultValues.length === 0) return null;
                
                // parse value procurando o primeiro valor numérico válido
                let numVal = null;
                for (const val of resultValues) {
                    let tempNum = val.value_numeric;
                    if (tempNum === null || tempNum === undefined) {
                        const parsed = parseFloat(String(val.value_text).replace(',', '.'));
                        if (!isNaN(parsed)) tempNum = parsed;
                    }
                    if (tempNum !== null && tempNum !== undefined) {
                        numVal = tempNum;
                        break;
                    }
                }
                
                if (numVal === null || numVal === undefined) return null;
                
                // build ISO timestamp
                let rawDate = null;
                if (attExam?.collection_date) {
                    rawDate = attExam.collection_date;
                    if (attExam.collection_time) {
                        rawDate = `${rawDate}T${attExam.collection_time}`;
                    } else {
                        rawDate = `${rawDate}T00:00:00`;
                    }
                } else {
                    rawDate = r.checked_at || r.released_at;
                    if (!rawDate && att?.attendance_date) {
                        rawDate = `${att.attendance_date}T00:00:00`;
                    }
                }

                if (!rawDate) return null;
                const histTime = new Date(rawDate).getTime();
                
                // CRITICAL RULE: only STRICTLY BEFORE current timestamp
                if (isNaN(histTime) || histTime >= currTime) return null;
                
                return {
                    id: r.id,
                    value: numVal,
                    rawDate: rawDate,
                    histTime: histTime
                };
            }).filter(Boolean);
            
            // Sort by date DESC and get max 3
            historico.sort((a, b) => b.histTime - a.histTime);
            return historico.slice(0, 3);
        } catch (error) {
            console.error('Erro ao buscar historico GLI:', error);
            return [];
        }
    },

    /**
     * Carrega a lista completa de exames do atendimento para visualização de status
     * na tela de Laudos (distinguindo LIBERADOS de PENDENTES).
     */
    carregarExamesDoAtendimento: async (attendanceId, protocolNumber, options = {}) => {
        try {
            const activeCategory = normalizeLaudosCategory(options?.categoria);
            let attId = attendanceId;
            if (!attId && protocolNumber) {
                const { data: att } = await supabase
                    .from('lab_attendances')
                    .select('id')
                    .eq('protocol_number', protocolNumber)
                    .maybeSingle();
                attId = att?.id;
            }
            if (!attId) return [];

            // 1. Buscar solicitações em lab_attendance_exams
            const { data: attExams, error: attExErr } = await supabase
                .from('lab_attendance_exams')
                .select('id, exam_id, status')
                .eq('attendance_id', attId)
                .neq('status', 'CANCELADO');

            if (attExErr) {
                console.warn('[Laudos] Aviso ao buscar lab_attendance_exams:', attExErr);
            }

            // 2. Buscar resultados em lab_results
            const { data: results, error: resErr } = await supabase
                .from('lab_results')
                .select('id, attendance_exam_id, exam_id, status, collection_version')
                .eq('attendance_id', attId)
                .neq('status', 'CANCELADO');

            if (resErr) throw resErr;

            // Coletar IDs de exames únicos
            const examIdSet = new Set();
            (attExams || []).forEach(ae => { if (ae.exam_id) examIdSet.add(ae.exam_id); });
            (results || []).forEach(r => { if (r.exam_id) examIdSet.add(r.exam_id); });
            const examIds = [...examIdSet];

            if (examIds.length === 0) return [];

            // 3. Buscar dados cadastrais dos exames
            const { data: exams, error: exErr } = await supabase
                .from('lab_exams')
                .select('id, code, name, print_order, prints_on_report')
                .in('id', examIds);

            if (exErr) throw exErr;

            const examMap = {};
            (exams || []).forEach(e => {
                examMap[e.id] = e;
            });

            // Mapear resultados por attendance_exam_id e por exam_id
            const resultsByExamId = {};
            const resultsByAEId = {};
            (results || []).forEach(r => {
                if (r.attendance_exam_id) resultsByAEId[r.attendance_exam_id] = r;
                if (r.exam_id && !resultsByExamId[r.exam_id]) resultsByExamId[r.exam_id] = r;
            });

            let unifiedList = [];

            if (attExams && attExams.length > 0) {
                unifiedList = attExams.map(ae => {
                    const r = resultsByAEId[ae.id] || resultsByExamId[ae.exam_id] || null;
                    const ex = examMap[ae.exam_id] || {};
                    const rawStatus = String(r?.status || ae.status || 'PENDENTE').trim().toUpperCase();
                    const isLiberado = rawStatus === 'LIBERADO';

                    return {
                        id: r?.id || ae.id,
                        result_id: r?.id || null,
                        attendance_exam_id: ae.id,
                        exam_id: ae.exam_id,
                        exameCodigo: ex.code || '',
                        exameNome: ex.name || '',
                        status: rawStatus,
                        collection_version: r?.collection_version,
                        isLiberado,
                        isPendente: !isLiberado,
                        examePrintOrder: ex.print_order ?? 999,
                        printsOnReport: ex.prints_on_report !== false
                    };
                });
            } else if (results && results.length > 0) {
                unifiedList = results.map(r => {
                    const ex = examMap[r.exam_id] || {};
                    const rawStatus = String(r.status || 'PENDENTE').trim().toUpperCase();
                    const isLiberado = rawStatus === 'LIBERADO';

                    return {
                        id: r.id,
                        result_id: r.id,
                        attendance_exam_id: r.attendance_exam_id || null,
                        exam_id: r.exam_id,
                        exameCodigo: ex.code || '',
                        exameNome: ex.name || '',
                        status: rawStatus,
                        collection_version: r?.collection_version,
                        isLiberado,
                        isPendente: !isLiberado,
                        examePrintOrder: ex.print_order ?? 999,
                        printsOnReport: ex.prints_on_report !== false
                    };
                });
            }

            if (activeCategory) {
                unifiedList = unifiedList.filter(item => matchesExamCategory(item.exameCodigo, activeCategory));
            }

            // Ordenar: print_order ASC → exameCodigo ASC → id ASC
            unifiedList.sort((a, b) => {
                const orderDiff = (a.examePrintOrder ?? 999) - (b.examePrintOrder ?? 999);
                if (orderDiff !== 0) return orderDiff;
                const codeDiff = (a.exameCodigo || '').localeCompare(b.exameCodigo || '');
                if (codeDiff !== 0) return codeDiff;
                return (a.id || '').localeCompare(b.id || '');
            });

            return unifiedList;
        } catch (error) {
            console.error('[Laudos] Erro ao carregar exames do atendimento:', error);
            return [];
        }
    }
};
