import { recoletaDateEnabled, coletaRelation, collectionDateFromResult, matchesCollectionDate } from './laboratorioColetaData';
import { supabase } from '../../lib/supabase';
import {
    CITOLOGIA_EXAM_CODE,
    LAB_EXAM_CATEGORIES,
    isCitologiaExam,
    matchesExamCategory
} from '../../utils/citologiaHelpers';
import {
    parseOperationalReference,
    compareProtocolNumbers,
    formatProtocolDisplay
} from '../../utils/laboratorioHelpers';

const OPERATIONAL_PROTOCOL_REGEX = /^(?:LAB-)?\d{4}-\d+$/i;

export const LAB_CONFERENCIA_VERSIONED_ACTIONS = Object.freeze({
    CONFERIR: 'CONFERIR',
    LIBERAR: 'LIBERAR',
    REABRIR: 'REABRIR'
});

const pickCollectionVersionField = (row) => {
    if (
        row &&
        typeof row === 'object' &&
        Object.prototype.hasOwnProperty.call(row, 'collection_version') &&
        row.collection_version !== undefined
    ) {
        return { collection_version: row.collection_version };
    }
    return {};
};

export function compareConferenciaProtocolsDesc(protocolA, protocolB, idA = '', idB = '') {
    const strA = protocolA === null || protocolA === undefined ? '' : String(protocolA).trim();
    const strB = protocolB === null || protocolB === undefined ? '' : String(protocolB).trim();
    const validA = OPERATIONAL_PROTOCOL_REGEX.test(strA);
    const validB = OPERATIONAL_PROTOCOL_REGEX.test(strB);

    if (validA && !validB) return -1;
    if (!validA && validB) return 1;

    const cmp = compareProtocolNumbers(strB, strA);
    if (cmp !== 0) return cmp;

    return String(idB || '').localeCompare(String(idA || ''));
}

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
    getVizinhoConferencia: async (currentAttendanceId, direction, _statusFilter = 'TODOS', options = {}) => {
        if (!currentAttendanceId) return null;

        const normalizedDirection = String(direction || '').trim().toLowerCase();
        if (normalizedDirection !== 'prev' && normalizedDirection !== 'next') {
            throw new Error('Direção de navegação inválida. Use "prev" ou "next".');
        }

        const activeCategory = normalizeConferenciaCategory(options?.categoria) || LAB_EXAM_CATEGORIES.GERAIS;
        let resolvedTenantId = options?.tenantId || null;

        if (!resolvedTenantId) {
            const { data: attRow, error: attErr } = await supabase
                .from('lab_attendances')
                .select('tenant_id')
                .eq('id', currentAttendanceId)
                .maybeSingle();
            if (attErr) throw attErr;
            resolvedTenantId = attRow?.tenant_id || null;
        }

        if (!resolvedTenantId) return null;

        const { data, error } = await supabase.rpc('rpc_lab_get_adjacent_protocol', {
            p_tenant_id: resolvedTenantId,
            p_attendance_id: currentAttendanceId,
            p_direction: normalizedDirection,
            p_category: activeCategory,
            p_context: 'CONFERENCIA'
        });

        if (error) {
            console.error('[getVizinhoConferencia] Erro na RPC rpc_lab_get_adjacent_protocol:', error);
            throw error;
        }

        const row = Array.isArray(data) ? data[0] : data;
        if (!row || !row.attendance_id) return null;

        return {
            id: row.attendance_id,
            attendance_id: row.attendance_id,
            protocol_number: row.protocol_number
        };
    },

    buscarExamesParaConferencia: async (filters = {}) => {
        try {
            const activeCategory = normalizeConferenciaCategory(filters.categoria);
            const tenantId = filters.tenantId || null;
            const exactAttendanceId = filters.attendanceId || null;
            const statusFilter = filters.status || 'DIGITADO';

            const hasExplicitLimit = filters.limit !== undefined && filters.limit !== null;
            const pageOffset = Math.max(0, parseInt(filters.offset ?? 0, 10) || 0);
            const pageLimit = hasExplicitLimit
                ? Math.min(999, Math.max(1, parseInt(filters.limit, 10) || 25))
                : 1000;

            const makeEmptyResult = () => {
                const empty = [];
                empty.totalAttendancesReal = 0;
                empty.hasMore = false;
                empty.nextOffset = pageOffset;
                empty.loadedAttendancesCount = 0;
                return empty;
            };

            const applyStatusToResultsQuery = (q) => {
                if (statusFilter === 'LIBERADO') return q.eq('status', 'LIBERADO');
                if (statusFilter === 'TODOS') return q.in('status', ['DIGITADO', 'LIBERADO']);
                return q.eq('status', 'DIGITADO');
            };

            // =========================================================================
            // CAMINHO RÁPIDO 1: Abertura exata de 1 atendimento por UUID + tenant (Setas)
            // Executa apenas 2 ondas paralelas (Promise.all), sem varredura da fila e
            // sem contagem redundante de lab_result_values.
            // =========================================================================
            if (exactAttendanceId) {
                let exactAttQuery = supabase
                    .from('lab_attendances')
                    .select('id, tenant_id, protocol_number, patient_id, attendance_date, attendance_time, requesting_doctor, delivery_location, agreement, attendance_origin')
                    .eq('id', exactAttendanceId);
                let exactResQuery = supabase
                    .from('lab_results')
                    .select('id, tenant_id, attendance_id, exam_id, status, collection_version, created_at, checked_by, released_by, responsible_name' + (recoletaDateEnabled() ? ',attendance_exam_id,' + coletaRelation : ''))
                    .eq('attendance_id', exactAttendanceId);

                if (tenantId) {
                    exactAttQuery = exactAttQuery.eq('tenant_id', tenantId);
                    exactResQuery = exactResQuery.eq('tenant_id', tenantId);
                }
                exactResQuery = applyStatusToResultsQuery(exactResQuery);

                const [attResp, resResp] = await Promise.all([exactAttQuery, exactResQuery]);
                if (attResp.error) throw attResp.error;
                if (resResp.error) throw resResp.error;

                const attendances = attResp.data || [];
                if (attendances.length === 0) return makeEmptyResult();

                const effectiveTenantId = tenantId || attendances[0]?.tenant_id || null;
                let results = (resResp.data || []).filter(
                    r => !effectiveTenantId || !r.tenant_id || r.tenant_id === effectiveTenantId
                );
                if (results.length === 0) return makeEmptyResult();

                const uniquePatIds = [...new Set(attendances.map(a => a.patient_id).filter(Boolean))];
                const examIds = [...new Set(results.map(r => r.exam_id).filter(Boolean))];

                const patPromise = uniquePatIds.length > 0
                    ? (() => {
                        let q = supabase
                            .from('lab_patients')
                            .select('id, code, full_name, birth_date, sex, cns, cpf')
                            .in('id', uniquePatIds);
                        if (effectiveTenantId) q = q.eq('tenant_id', effectiveTenantId);
                        return q;
                    })()
                    : Promise.resolve({ data: [], error: null });

                const exPromise = examIds.length > 0
                    ? (() => {
                        let q = supabase
                            .from('lab_exams')
                            .select('id, code, name, material, method, requires_conference')
                            .in('id', examIds);
                        if (effectiveTenantId) q = q.eq('tenant_id', effectiveTenantId);
                        return q;
                    })()
                    : Promise.resolve({ data: [], error: null });

                const [patResp, exResp] = await Promise.all([patPromise, exPromise]);
                if (patResp.error) throw patResp.error;
                if (exResp.error) throw exResp.error;

                const patients = patResp.data || [];
                const exams = (exResp.data || []).filter(e => {
                    if (e.requires_conference !== true) return false;
                    return activeCategory ? matchesExamCategory(e.code, activeCategory) : true;
                });

                const validExamIds = new Set(exams.map(e => e.id));
                results = results.filter(r => validExamIds.has(r.exam_id));
                if (results.length === 0) return makeEmptyResult();

                const patientMap = Object.fromEntries(patients.map(p => [p.id, p]));
                const attendanceMap = Object.fromEntries(attendances.map(a => [a.id, a]));
                const examMap = Object.fromEntries(exams.map(e => [e.id, e]));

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
                        attendance_id: att.id,
                        tenant_id: att.tenant_id || r.tenant_id || effectiveTenantId || null,
                        protocolo: att.protocol_number,
                        protocoloDisplay: formatProtocolDisplay(att.protocol_number),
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
                        ...pickCollectionVersionField(r),
                        ...(recoletaDateEnabled() ? { attendance_exam_id: r.attendance_exam_id, collection_date: collectionDateFromResult(r, att.attendance_date) } : {}),
                        checked_by: r.checked_by,
                        released_by: r.released_by,
                        responsible_name: r.responsible_name,
                        parametros: 0
                    };
                }).filter(Boolean);

                fila.hasMore = false;
                fila.nextOffset = 1;
                fila.loadedAttendancesCount = 1;
                fila.totalAttendancesReal = fila.length > 0 ? 1 : 0;
                return fila;
            }

            // =========================================================================
            // CAMINHO RÁPIDO 2: Listagem paginada progressiva da fila (ex.: 25 por lote)
            // Ordenada numericamente por protocolo no banco ANTES do OFFSET/LIMIT.
            // =========================================================================
            let patients = [];
            let matchedPatientIds = null;

            const cleanPatient = typeof filters.patient === 'string' ? filters.patient.trim() : '';
            const cleanPatientCode = filters.patientCode !== undefined && filters.patientCode !== null
                ? String(filters.patientCode).trim()
                : '';

            if (cleanPatient || cleanPatientCode) {
                let patQuery = supabase
                    .from('lab_patients')
                    .select('id, code, full_name, birth_date, sex, cns, cpf');
                if (tenantId) {
                    patQuery = patQuery.eq('tenant_id', tenantId);
                }
                if (cleanPatient) {
                    patQuery = patQuery.ilike('full_name', `%${cleanPatient}%`);
                }
                if (cleanPatientCode) {
                    patQuery = patQuery.eq('code', cleanPatientCode);
                }
                const { data: patData, error: patError } = await patQuery;
                if (patError) throw patError;

                patients = patData || [];
                if (patients.length === 0) return makeEmptyResult();
                matchedPatientIds = patients.map(p => p.id);
            }

            const rawProtocolFilter = typeof (filters.protocol ?? filters.protocolo) === 'string'
                ? String(filters.protocol ?? filters.protocolo).trim()
                : '';

            let protocolYear = null;
            let protocolSequence = null;
            let protocolExact = null;

            if (rawProtocolFilter) {
                const parsedProtocol = parseOperationalReference(rawProtocolFilter);
                if (parsedProtocol.kind === 'FULL_PROTOCOL' || parsedProtocol.kind === 'SHORT_PROTOCOL') {
                    protocolYear = parsedProtocol.year;
                    protocolSequence = parsedProtocol.sequence;
                } else if (parsedProtocol.kind === 'NUMERIC_AMBIGUOUS') {
                    protocolSequence = parsedProtocol.sequence;
                } else if (parsedProtocol.kind === 'OTHER') {
                    protocolExact = parsedProtocol.normalized;
                }
            }

            const cleanDate = typeof filters.date === 'string' && filters.date.trim()
                ? filters.date.trim()
                : null;

            // Solicita pageLimit + 1 quando paginado para detectar `hasMore` sem COUNT(*) global
            const useCollectionDates = recoletaDateEnabled() && Boolean(cleanDate);
            const rpcFetchLimit = hasExplicitLimit ? Math.min(1000, pageLimit + 1) : 1000;
            let attendances = [];
            let hasMore = false;

            const { data: rpcAttendances, error: rpcErr } = await supabase.rpc(useCollectionDates ? 'rpc_lab_list_attendances_recoleta' : 'rpc_lab_list_attendances_by_protocol', {
                p_tenant_id: tenantId,
                p_context: 'CONFERENCIA',
                p_category: activeCategory || null,
                p_conference_status: statusFilter,
                p_date_from: cleanDate,
                p_date_to: cleanDate,
                p_patient_ids: matchedPatientIds,
                p_attendance_origin: filters.attendance_origin || null,
                p_attendance_id: null,
                p_protocol_year: protocolYear,
                p_protocol_sequence: protocolSequence,
                p_protocol_exact: protocolExact,
                p_offset: pageOffset,
                p_limit: rpcFetchLimit
            });

            if (rpcErr) {
                if (rpcErr.code === 'PGRST202' && !useCollectionDates) {
                    console.warn('[LAB][CONFERENCIA] RPC rpc_lab_list_attendances_by_protocol ausente no banco; aplicando fallback local.');
                    let citologiaExamIds = [];
                    if (activeCategory) {
                        citologiaExamIds = await resolveCitologiaExamIds(tenantId);
                        if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA && citologiaExamIds.length === 0) {
                            return makeEmptyResult();
                        }
                    }

                    let fbQuery = supabase
                        .from('lab_attendances')
                        .select('id, tenant_id, protocol_number, patient_id, attendance_date, attendance_time, requesting_doctor, delivery_location, agreement, attendance_origin, lab_results!inner(status, exam_id)');

                    if (tenantId) fbQuery = fbQuery.eq('tenant_id', tenantId);
                    if (cleanDate) fbQuery = fbQuery.eq('attendance_date', cleanDate);
                    if (filters.attendance_origin) fbQuery = fbQuery.eq('attendance_origin', filters.attendance_origin);
                    if (matchedPatientIds && matchedPatientIds.length > 0) fbQuery = fbQuery.in('patient_id', matchedPatientIds);

                    if (protocolExact) {
                        fbQuery = fbQuery.ilike('protocol_number', protocolExact);
                    } else if (protocolYear !== null && protocolSequence !== null) {
                        const paddedSeq = String(protocolSequence).padStart(4, '0');
                        const rawSeq = String(protocolSequence);
                        const candidates = Array.from(new Set([
                            `LAB-${protocolYear}-${paddedSeq}`,
                            `LAB-${protocolYear}-${rawSeq}`,
                            `${protocolYear}-${paddedSeq}`,
                            `${protocolYear}-${rawSeq}`
                        ]));
                        fbQuery = fbQuery.in('protocol_number', candidates);
                    } else if (protocolSequence !== null) {
                        const paddedSeq = String(protocolSequence).padStart(4, '0');
                        const rawSeq = String(protocolSequence);
                        const orFilters = Array.from(new Set([
                            `protocol_number.ilike.%-${paddedSeq}`,
                            `protocol_number.ilike.%-${rawSeq}`
                        ]));
                        fbQuery = fbQuery.or(orFilters.join(','));
                    }

                    if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
                        fbQuery = fbQuery.in('lab_results.exam_id', citologiaExamIds);
                    } else if (activeCategory === LAB_EXAM_CATEGORIES.GERAIS && citologiaExamIds.length > 0) {
                        fbQuery = fbQuery.not('lab_results.exam_id', 'in', `(${citologiaExamIds.join(',')})`);
                    }

                    if (statusFilter === 'LIBERADO') {
                        fbQuery = fbQuery.eq('lab_results.status', 'LIBERADO');
                    } else if (statusFilter === 'TODOS') {
                        fbQuery = fbQuery.in('lab_results.status', ['DIGITADO', 'LIBERADO']);
                    } else {
                        fbQuery = fbQuery.eq('lab_results.status', 'DIGITADO');
                    }

                    const { data: fbData, error: fbErr } = await fbQuery;
                    if (fbErr) throw fbErr;

                    let fbCleaned = (fbData || []).map(att => {
                        const { lab_results: _ignored, ...rest } = att;
                        return rest;
                    });

                    if (protocolYear !== null || protocolSequence !== null) {
                        fbCleaned = fbCleaned.filter(att => {
                            const parsed = parseOperationalReference(att?.protocol_number);
                            if (parsed.kind !== 'FULL_PROTOCOL' && parsed.kind !== 'SHORT_PROTOCOL') return false;
                            if (protocolYear !== null && parsed.year !== protocolYear) return false;
                            if (protocolSequence !== null && parsed.sequence !== protocolSequence) return false;
                            return true;
                        });
                    }

                    fbCleaned.sort((a, b) => compareConferenciaProtocolsDesc(a?.protocol_number, b?.protocol_number, a?.id, b?.id));
                    const sliced = fbCleaned.slice(pageOffset, pageOffset + rpcFetchLimit);
                    if (hasExplicitLimit && sliced.length > pageLimit) {
                        hasMore = true;
                        attendances = sliced.slice(0, pageLimit);
                    } else {
                        hasMore = !hasExplicitLimit && sliced.length >= 1000;
                        attendances = sliced;
                    }
                } else {
                    throw rpcErr;
                }
            } else {
                const rawBatch = rpcAttendances || [];
                if (hasExplicitLimit && rawBatch.length > pageLimit) {
                    hasMore = true;
                    attendances = rawBatch.slice(0, pageLimit);
                } else {
                    hasMore = !hasExplicitLimit && rawBatch.length >= 1000;
                    attendances = rawBatch;
                }
            }

            if (!attendances || attendances.length === 0) return makeEmptyResult();

            const effectiveTenantId = tenantId || attendances[0]?.tenant_id || null;
            const filteredAttendances = attendances;
            const attIds = filteredAttendances.map(a => a.id);

            // Passo 2: Buscar pacientes (se ainda não buscados) e resultados EM PARALELO
            const fetchPatientsParallel = async () => {
                if (matchedPatientIds) return patients;
                const uniquePatIds = [...new Set(filteredAttendances.map(a => a.patient_id).filter(Boolean))];
                if (uniquePatIds.length === 0) return [];
                const promises = [];
                for (let i = 0; i < uniquePatIds.length; i += 100) {
                    const chunk = uniquePatIds.slice(i, i + 100);
                    let q = supabase
                        .from('lab_patients')
                        .select('id, code, full_name, birth_date, sex, cns, cpf')
                        .in('id', chunk);
                    if (effectiveTenantId) q = q.eq('tenant_id', effectiveTenantId);
                    promises.push(q);
                }
                const responses = await Promise.all(promises);
                const list = [];
                for (const { data: patData, error: patError } of responses) {
                    if (patError) throw patError;
                    if (patData) list.push(...patData);
                }
                return list;
            };

            const fetchResultsParallel = async () => {
                const promises = [];
                for (let i = 0; i < attIds.length; i += 100) {
                    const chunk = attIds.slice(i, i + 100);
                    let q = supabase
                        .from('lab_results')
                        .select('id, tenant_id, attendance_id, exam_id, status, collection_version, created_at, checked_by, released_by, responsible_name' + (recoletaDateEnabled() ? ',attendance_exam_id,' + coletaRelation : ''))
                        .in('attendance_id', chunk);
                    if (effectiveTenantId) q = q.eq('tenant_id', effectiveTenantId);
                    q = applyStatusToResultsQuery(q);
                    promises.push(q);
                }
                const responses = await Promise.all(promises);
                const list = [];
                for (const { data: resData, error: resError } of responses) {
                    if (resError) throw resError;
                    if (resData) list.push(...resData);
                }
                return list;
            };

            const [loadedPatients, loadedResults] = await Promise.all([
                fetchPatientsParallel(),
                fetchResultsParallel()
            ]);

            patients = loadedPatients;
            const attById = new Map(filteredAttendances.map(a => [a.id, a]));
            let results = useCollectionDates ? loadedResults.filter(r => matchesCollectionDate(r, attById.get(r.attendance_id)?.attendance_date, cleanDate, cleanDate)) : loadedResults;

            if (results.length === 0) {
                const empty = makeEmptyResult();
                empty.hasMore = hasMore;
                empty.nextOffset = pageOffset + filteredAttendances.length;
                return empty;
            }

            // Passo 3: Buscar catálogo dos exames correspondentes em paralelo
            const examIds = [...new Set(results.map(r => r.exam_id).filter(Boolean))];
            const examPromises = [];
            for (let i = 0; i < examIds.length; i += 100) {
                const chunk = examIds.slice(i, i + 100);
                let exChunkQuery = supabase
                    .from('lab_exams')
                    .select('id, code, name, material, method, requires_conference')
                    .in('id', chunk);
                if (effectiveTenantId) {
                    exChunkQuery = exChunkQuery.eq('tenant_id', effectiveTenantId);
                }
                examPromises.push(exChunkQuery);
            }
            const examResponses = await Promise.all(examPromises);
            let exams = [];
            for (const { data: exData, error: exError } of examResponses) {
                if (exError) throw exError;
                if (exData) exams.push(...exData);
            }

            exams = exams.filter(e => {
                if (e.requires_conference !== true) return false;
                if (activeCategory) {
                    return matchesExamCategory(e.code, activeCategory);
                }
                return true;
            });

            const validExamIds = new Set(exams.map(e => e.id));
            results = results.filter(r => validExamIds.has(r.exam_id));

            if (results.length === 0) {
                const empty = makeEmptyResult();
                empty.hasMore = hasMore;
                empty.nextOffset = pageOffset + filteredAttendances.length;
                return empty;
            }

            // Passo 4: Mapeamento final da fila propagando attendance_id e tenant_id (sem varrer lab_result_values)
            const patientMap = Object.fromEntries(patients.map(p => [p.id, p]));
            const attendanceMap = Object.fromEntries(filteredAttendances.map(a => [a.id, a]));
            const examMap = Object.fromEntries(exams.map(e => [e.id, e]));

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
                    attendance_id: att.id,
                    tenant_id: att.tenant_id || r.tenant_id || effectiveTenantId || null,
                    protocolo: att.protocol_number,
                    protocoloDisplay: formatProtocolDisplay(att.protocol_number),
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
                    ...pickCollectionVersionField(r),
                        ...(recoletaDateEnabled() ? { attendance_exam_id: r.attendance_exam_id, collection_date: collectionDateFromResult(r, att.attendance_date) } : {}),
                    checked_by: r.checked_by,
                    released_by: r.released_by,
                    responsible_name: r.responsible_name,
                    parametros: 0
                };
            }).filter(Boolean);

            fila.sort((a, b) =>
                compareConferenciaProtocolsDesc(a.protocolo, b.protocolo, a.attendance_id, b.attendance_id)
            );

            const distinctAttendancesInFila = new Set(fila.map(f => f.attendance_id || f.protocolo)).size;
            fila.hasMore = hasMore;
            fila.nextOffset = pageOffset + filteredAttendances.length;
            fila.loadedAttendancesCount = filteredAttendances.length;
            fila.totalAttendancesReal = hasMore ? null : distinctAttendancesInFila;

            return fila;
        } catch (error) {
            console.error('Erro ao buscar exames para conferência:', error);
            throw error;
        }
    },

    carregarDetalhesResultado: async (resultId) => {
        try {
            const { data: resultRow, error } = await supabase
                .from('lab_results')
                .select('id, status, collection_version, lab_result_values(*)' + (recoletaDateEnabled() ? ',attendance_exam_id,' + coletaRelation : ''))
                .eq('id', resultId)
                .order('display_order', { referencedTable: 'lab_result_values', ascending: true })
                .maybeSingle();

            if (error) throw error;

            const values = Array.isArray(resultRow?.lab_result_values)
                ? [...resultRow.lab_result_values]
                : [];
            values.sort((a, b) => {
                const orderA =
                    a?.display_order === null || a?.display_order === undefined
                        ? Number.MAX_SAFE_INTEGER
                        : Number(a.display_order);
                const orderB =
                    b?.display_order === null || b?.display_order === undefined
                        ? Number.MAX_SAFE_INTEGER
                        : Number(b.display_order);
                return orderA - orderB;
            });

            if (
                resultRow &&
                Object.prototype.hasOwnProperty.call(resultRow, 'collection_version') &&
                resultRow.collection_version !== undefined
            ) {
                values.collection_version = resultRow.collection_version;
                values.hasCollectionVersion = true;
            } else {
                values.hasCollectionVersion = false;
            }
            if (recoletaDateEnabled()) {
                values.attendance_exam_id = resultRow?.attendance_exam_id;
                values.collection_date = collectionDateFromResult(resultRow, null);
            }
            values.loadedResultId = resultRow?.id;
            values.loadedResultStatus = resultRow?.status;
            return values;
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
    },

    /**
     * Executa ação versionada no resultado (`CONFERIR`, `LIBERAR`, `REABRIR`) via `rpc_lab_result_action_versioned`.
     * A versão esperada (p_expected_collection_version) deve vir explicitamente do resultado carregado
     * (0 é válido; não usa fallback quando ausente e nunca consulta nova versão antes de gravar).
     */
    executarAcaoResultadoVersionada: async (resultIdOrParams, expectedCollectionVersion, action) => {
        const isObjArg = resultIdOrParams !== null && typeof resultIdOrParams === 'object';

        const resolvedResultId = isObjArg
            ? (resultIdOrParams.p_result_id !== undefined
                ? resultIdOrParams.p_result_id
                : (resultIdOrParams.resultId !== undefined ? resultIdOrParams.resultId : resultIdOrParams.result_id))
            : resultIdOrParams;

        const resolvedExpectedVersion = isObjArg
            ? (resultIdOrParams.p_expected_collection_version !== undefined
                ? resultIdOrParams.p_expected_collection_version
                : (resultIdOrParams.expectedCollectionVersion !== undefined
                    ? resultIdOrParams.expectedCollectionVersion
                    : resultIdOrParams.expected_collection_version))
            : expectedCollectionVersion;

        const rawAction = isObjArg
            ? (resultIdOrParams.p_action !== undefined ? resultIdOrParams.p_action : resultIdOrParams.action)
            : action;

        const resolvedAction =
            typeof rawAction === 'string' ? rawAction.trim().toUpperCase() : (rawAction ?? null);

        const { data, error } = await supabase.rpc('rpc_lab_result_action_versioned', {
            p_result_id: resolvedResultId ?? null,
            p_expected_collection_version:
                resolvedExpectedVersion === undefined ? null : resolvedExpectedVersion,
            p_action: resolvedAction
        });

        if (error) {
            console.error('[laboratorioConferenciaService] Erro em rpc_lab_result_action_versioned:', error);
            throw error;
        }

        return data;
    },

    conferirResultadoVersionado: async (resultIdOrParams, expectedCollectionVersion) => {
        if (resultIdOrParams !== null && typeof resultIdOrParams === 'object') {
            return laboratorioConferenciaService.executarAcaoResultadoVersionada({
                ...resultIdOrParams,
                p_action: LAB_CONFERENCIA_VERSIONED_ACTIONS.CONFERIR,
                action: LAB_CONFERENCIA_VERSIONED_ACTIONS.CONFERIR
            });
        }
        return laboratorioConferenciaService.executarAcaoResultadoVersionada(
            resultIdOrParams,
            expectedCollectionVersion,
            LAB_CONFERENCIA_VERSIONED_ACTIONS.CONFERIR
        );
    },

    liberarResultadoVersionado: async (resultIdOrParams, expectedCollectionVersion) => {
        if (resultIdOrParams !== null && typeof resultIdOrParams === 'object') {
            return laboratorioConferenciaService.executarAcaoResultadoVersionada({
                ...resultIdOrParams,
                p_action: LAB_CONFERENCIA_VERSIONED_ACTIONS.LIBERAR,
                action: LAB_CONFERENCIA_VERSIONED_ACTIONS.LIBERAR
            });
        }
        return laboratorioConferenciaService.executarAcaoResultadoVersionada(
            resultIdOrParams,
            expectedCollectionVersion,
            LAB_CONFERENCIA_VERSIONED_ACTIONS.LIBERAR
        );
    },

    reabrirResultadoVersionado: async (resultIdOrParams, expectedCollectionVersion) => {
        if (resultIdOrParams !== null && typeof resultIdOrParams === 'object') {
            return laboratorioConferenciaService.executarAcaoResultadoVersionada({
                ...resultIdOrParams,
                p_action: LAB_CONFERENCIA_VERSIONED_ACTIONS.REABRIR,
                action: LAB_CONFERENCIA_VERSIONED_ACTIONS.REABRIR
            });
        }
        return laboratorioConferenciaService.executarAcaoResultadoVersionada(
            resultIdOrParams,
            expectedCollectionVersion,
            LAB_CONFERENCIA_VERSIONED_ACTIONS.REABRIR
        );
    }
};
