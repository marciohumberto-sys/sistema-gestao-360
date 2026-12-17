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
    compareProtocolNumbers
} from '../../utils/laboratorioHelpers';

const OPERATIONAL_PROTOCOL_REGEX = /^(?:LAB-)?\d{4}-\d+$/i;

export const LAB_RESULT_VERSIONED_ACTIONS = Object.freeze({
    CONFERIR: 'CONFERIR',
    LIBERAR: 'LIBERAR',
    REABRIR: 'REABRIR'
});

function hasOwnCollectionVersion(row) {
    return (
        Boolean(row) &&
        typeof row === 'object' &&
        Object.prototype.hasOwnProperty.call(row, 'collection_version') &&
        row.collection_version !== undefined
    );
}

function normalizeValueItemForVersionedSave(v) {
    if (!v || typeof v !== 'object') return null;

    const isPCR = v._isPCRExam === true;
    const hasNumericOperator =
        v._hasNumericOperator === true ||
        v._saveNumericAsText === true ||
        (
            v.result_type === 'NUMERICO' &&
            (v.value_numeric === null || v.value_numeric === undefined) &&
            typeof v.value_text === 'string' &&
            v.value_text.trim() !== ''
        );

    let value_numeric = null;
    let value_text = null;

    if (v.result_type === 'NUMERICO' && !isPCR && !hasNumericOperator) {
        if (v.value_numeric !== '' && v.value_numeric !== null && v.value_numeric !== undefined) {
            const parsed =
                typeof v.value_numeric === 'number'
                    ? v.value_numeric
                    : parseFloat(String(v.value_numeric).replace(',', '.'));
            value_numeric = Number.isNaN(parsed) ? null : parsed;
        } else {
            value_numeric = null;
        }
        value_text = null;
    } else {
        value_text = v.value_text !== undefined ? v.value_text : null;
        value_numeric = null;
    }

    const normalized = {
        value_id: v.value_id || null,
        parameter_id: v.parameter_id || null,
        exam_id: v.exam_id || null,
        display_order: v.display_order !== undefined ? v.display_order : null,
        parameter_code: v.parameter_code || v.code || null,
        parameter_name: v.parameter_name || v.name || null,
        result_type: v.result_type || null,
        unit: v.unit !== undefined ? v.unit : null,
        min_value: v.min_value !== undefined ? v.min_value : null,
        max_value: v.max_value !== undefined ? v.max_value : null,
        value_numeric,
        value_text,
        observation: v.observation !== undefined ? v.observation : null
    };

    if (v.reference_text !== undefined) {
        normalized.reference_text = v.reference_text;
    }

    return normalized;
}

function buildVersionedSaveOptions(generalObservation = undefined, analyzerOptions = {}) {
    const optsObj = analyzerOptions && typeof analyzerOptions === 'object' ? analyzerOptions : {};
    const options = {};

    const resolvedGeneralObs =
        generalObservation !== undefined
            ? generalObservation
            : optsObj.general_observation;

    if (resolvedGeneralObs !== undefined) {
        options.general_observation = resolvedGeneralObs;
    }

    const rawSelectedAnalyzer =
        typeof analyzerOptions === 'string'
            ? analyzerOptions
            : (optsObj.selected_analyzer !== undefined
                ? optsObj.selected_analyzer
                : optsObj.selectedAnalyzer);

    if (rawSelectedAnalyzer !== undefined) {
        options.selected_analyzer = rawSelectedAnalyzer || null;
    }

    const rawIsAnalyzerChanged =
        optsObj.is_analyzer_changed !== undefined
            ? optsObj.is_analyzer_changed
            : optsObj.isAnalyzerChanged;

    if (rawIsAnalyzerChanged !== undefined) {
        options.is_analyzer_changed = Boolean(rawIsAnalyzerChanged);
    }

    return options;
}

export function compareProtocolsNumericDesc(protocolA, protocolB, idA = '', idB = '') {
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

class LaboratorioResultadosService {
    
    // Filtro temporário para teste inicial da integração
    static TEST_PROTOCOL = 'TESTE-LAB-001';

    constructor() {
        this._citologiaExamIdsCache = new Map();
    }

    _normalizeCategory(categoria) {
        if (categoria === undefined || categoria === null) return null;
        const normalized = String(categoria).trim().toUpperCase();
        if (normalized === LAB_EXAM_CATEGORIES.GERAIS || normalized === LAB_EXAM_CATEGORIES.CITOLOGIA) {
            return normalized;
        }
        return null;
    }

    async _resolveCitologiaExamIds(tenantId = null) {
        const cacheKey = tenantId ? String(tenantId) : '__rls__';
        const cached = this._citologiaExamIdsCache.get(cacheKey);
        if (Array.isArray(cached) && cached.length > 0) {
            return cached;
        }

        // Não filtra is_active para incluir exames CIT históricos caso sejam desativados no catálogo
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
            this._citologiaExamIdsCache.set(cacheKey, ids);
        }
        return ids;
    }

    async _fetchCandidatesFallback({
        activeCategory,
        citologiaExamIds,
        tenantId,
        attendanceId,
        effectiveDateFrom,
        effectiveDateTo,
        patientIds,
        attendance_origin,
        protocolYear,
        protocolSequence,
        protocolExact,
        from,
        to
    }) {
        let query;
        if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
            query = supabase
                .from('lab_attendances')
                .select('*, lab_attendance_exams!inner(exam_id)')
                .in('lab_attendance_exams.exam_id', citologiaExamIds);
        } else if (activeCategory === LAB_EXAM_CATEGORIES.GERAIS && citologiaExamIds.length > 0) {
            query = supabase
                .from('lab_attendances')
                .select('*, lab_attendance_exams!inner(exam_id)')
                .not('lab_attendance_exams.exam_id', 'in', `(${citologiaExamIds.join(',')})`);
        } else {
            query = supabase.from('lab_attendances').select('*');
        }

        if (tenantId) {
            query = query.eq('tenant_id', tenantId);
        }
        if (attendanceId) {
            query = query.eq('id', attendanceId);
        }
        if (effectiveDateFrom && effectiveDateTo && effectiveDateFrom !== effectiveDateTo) {
            query = query.gte('attendance_date', effectiveDateFrom).lte('attendance_date', effectiveDateTo);
        } else if (effectiveDateFrom) {
            query = query.eq('attendance_date', effectiveDateFrom);
        } else if (effectiveDateTo) {
            query = query.lte('attendance_date', effectiveDateTo);
        }
        if (patientIds) {
            query = query.in('patient_id', patientIds);
        }
        if (attendance_origin) {
            query = query.eq('attendance_origin', attendance_origin);
        }
        if (protocolExact) {
            query = query.ilike('protocol_number', protocolExact);
        } else if (protocolYear !== null && protocolSequence !== null) {
            const paddedSeq = String(protocolSequence).padStart(4, '0');
            const rawSeq = String(protocolSequence);
            const candidates = Array.from(new Set([
                `LAB-${protocolYear}-${paddedSeq}`,
                `LAB-${protocolYear}-${rawSeq}`,
                `${protocolYear}-${paddedSeq}`,
                `${protocolYear}-${rawSeq}`
            ]));
            query = query.in('protocol_number', candidates);
        } else if (protocolSequence !== null) {
            const paddedSeq = String(protocolSequence).padStart(4, '0');
            const rawSeq = String(protocolSequence);
            const orFilters = Array.from(new Set([
                `protocol_number.ilike.%-${paddedSeq}`,
                `protocol_number.ilike.%-${rawSeq}`
            ]));
            query = query.or(orFilters.join(','));
        }

        const { data, error } = await query;
        if (error) throw error;

        let cleaned = (data || []).map(att => {
            if (att && Object.prototype.hasOwnProperty.call(att, 'lab_attendance_exams')) {
                const { lab_attendance_exams: _ignored, ...cleanAtt } = att;
                return cleanAtt;
            }
            return att;
        });

        if (protocolYear !== null || protocolSequence !== null) {
            cleaned = cleaned.filter(att => {
                const parsed = parseOperationalReference(att?.protocol_number);
                if (parsed.kind !== 'FULL_PROTOCOL' && parsed.kind !== 'SHORT_PROTOCOL') return false;
                if (protocolYear !== null && parsed.year !== protocolYear) return false;
                if (protocolSequence !== null && parsed.sequence !== protocolSequence) return false;
                return true;
            });
        }

        cleaned.sort((a, b) => compareProtocolsNumericDesc(a?.protocol_number, b?.protocol_number, a?.id, b?.id));
        return cleaned.slice(from, to + 1);
    }

    async buscarAtendimentosProgressivos({ filtros = {}, cursor = 0, limit = 20 } = {}) {
        try {
            const {
                dataInicial,
                dataFinal,
                protocolo,
                protocol,
                paciente,
                patient_code,
                status,
                attendance_origin,
                categoria,
                tenantId,
                attendanceId
            } = filtros || {};
            const activeCategory = this._normalizeCategory(categoria);

            const targetLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
            let currentOffset = Math.max(0, parseInt(cursor?.offset ?? cursor, 10) || 0);

            const rawProtocolFilter = typeof (protocolo ?? protocol) === 'string'
                ? String(protocolo ?? protocol).trim()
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

            console.debug('[LAB][RESULTADOS] Busca progressiva iniciada', {
                dataInicial,
                dataFinal,
                protocolo: rawProtocolFilter,
                paciente,
                patient_code,
                status,
                attendance_origin,
                categoria: activeCategory,
                currentOffset,
                targetLimit
            });

            let citologiaExamIds = null;

            let patientIds = null;
            const cleanPaciente = typeof paciente === 'string' ? paciente.trim() : '';
            const cleanPatientCode = patient_code !== undefined && patient_code !== null ? String(patient_code).trim() : '';
            if (cleanPaciente || cleanPatientCode) {
                let patientQuery = supabase.from('lab_patients').select('id');
                if (tenantId) {
                    patientQuery = patientQuery.eq('tenant_id', tenantId);
                }
                if (cleanPaciente) {
                    patientQuery = patientQuery.ilike('full_name', `%${cleanPaciente}%`);
                }
                if (cleanPatientCode) {
                    patientQuery = patientQuery.eq('code', cleanPatientCode);
                }
                const { data: patients, error: errPat } = await patientQuery;
                if (errPat) throw errPat;
                patientIds = patients?.map(p => p.id) || [];
                if (patientIds.length === 0) {
                    return {
                        items: [],
                        nextCursor: currentOffset,
                        hasMore: false,
                        exhausted: true,
                        scannedCount: 0
                    };
                }
            }

            const dataInicialNormalizada = typeof dataInicial === 'string' ? dataInicial.trim() : '';
            const dataFinalNormalizada = typeof dataFinal === 'string' ? dataFinal.trim() : '';
            if (dataInicialNormalizada) {
                const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
                if (!DATE_ONLY_REGEX.test(dataInicialNormalizada)) {
                    throw new Error('Data inicial inválida. Use o formato YYYY-MM-DD.');
                }
            }
            if (dataFinalNormalizada) {
                const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
                if (!DATE_ONLY_REGEX.test(dataFinalNormalizada)) {
                    throw new Error('Data final inválida. Use o formato YYYY-MM-DD.');
                }
            }

            const effectiveDateFrom = dataInicialNormalizada || null;
            const effectiveDateTo = dataFinalNormalizada
                ? dataFinalNormalizada
                : (dataInicialNormalizada || null);

            const useCollectionDates = recoletaDateEnabled() && Boolean(effectiveDateFrom || effectiveDateTo);
            const CANDIDATE_CHUNK_SIZE = 30;
            const MAX_ITERATIONS = 12; // Segurança para escanear até ~360 candidatos por requisição se necessário
            let iteration = 0;

            const accumulatedItems = [];
            let hasMoreCandidates = true;
            let totalScanned = 0;

            while (accumulatedItems.length < targetLimit && hasMoreCandidates && iteration < MAX_ITERATIONS) {
                iteration++;
                const from = currentOffset;
                const to = from + CANDIDATE_CHUNK_SIZE - 1;

                let candidates = [];
                const { data: rpcBatch, error: errRpc } = await supabase.rpc(useCollectionDates ? 'rpc_lab_list_attendances_recoleta' : 'rpc_lab_list_attendances_by_protocol', {
                    p_tenant_id: tenantId || null,
                    p_context: 'RESULTADOS',
                    p_category: activeCategory || null,
                    p_conference_status: 'TODOS',
                    p_date_from: effectiveDateFrom,
                    p_date_to: effectiveDateTo,
                    p_patient_ids: patientIds,
                    p_attendance_origin: attendance_origin || null,
                    p_attendance_id: attendanceId || null,
                    p_protocol_year: protocolYear,
                    p_protocol_sequence: protocolSequence,
                    p_protocol_exact: protocolExact,
                    p_offset: from,
                    p_limit: CANDIDATE_CHUNK_SIZE
                });

                if (errRpc) {
                    if (errRpc.code === 'PGRST202' && !useCollectionDates) {
                        console.warn('[LAB][RESULTADOS] RPC rpc_lab_list_attendances_by_protocol ausente no banco; aplicando fallback local.');
                        if (activeCategory && citologiaExamIds === null) {
                            citologiaExamIds = await this._resolveCitologiaExamIds(tenantId || null);
                            if (activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA && citologiaExamIds.length === 0) {
                                hasMoreCandidates = false;
                                break;
                            }
                        }
                        candidates = await this._fetchCandidatesFallback({
                            activeCategory,
                            citologiaExamIds: citologiaExamIds || [],
                            tenantId: tenantId || null,
                            attendanceId: attendanceId || null,
                            effectiveDateFrom,
                            effectiveDateTo,
                            patientIds,
                            attendance_origin: attendance_origin || null,
                            protocolYear,
                            protocolSequence,
                            protocolExact,
                            from,
                            to
                        });
                    } else {
                        throw errRpc;
                    }
                } else {
                    candidates = rpcBatch || [];
                }

                totalScanned += candidates.length;

                if (candidates.length === 0) {
                    hasMoreCandidates = false;
                    break;
                }

                if (candidates.length < CANDIDATE_CHUNK_SIZE) {
                    hasMoreCandidates = false;
                }

                // Processa e classifica os candidatos deste lote respeitando a categoria e tenant
                const processedCandidates = await this._processarLoteCandidatos(candidates, status, {
                    categoria: activeCategory,
                    tenantId: tenantId || null,
                    dateFrom: useCollectionDates ? effectiveDateFrom : null,
                    dateTo: useCollectionDates ? effectiveDateTo : null
                });

                // Itera candidato a candidato consumido para avançar o cursor com precisão
                let consumedInBatch = 0;
                for (let k = 0; k < candidates.length; k++) {
                    const item = processedCandidates[k];
                    consumedInBatch = k + 1;
                    if (item) {
                        accumulatedItems.push(item);
                        if (accumulatedItems.length === targetLimit) {
                            break;
                        }
                    }
                }

                currentOffset += consumedInBatch;

                // Se não consumimos todo o lote porque atingimos targetLimit, ainda há candidatos no lote
                if (consumedInBatch < candidates.length) {
                    hasMoreCandidates = true;
                    break;
                }
            }

            const exhausted = !hasMoreCandidates && accumulatedItems.length < targetLimit;
            const hasMore = hasMoreCandidates;

            return {
                items: accumulatedItems,
                nextCursor: currentOffset,
                hasMore,
                exhausted,
                scannedCount: totalScanned
            };
        } catch (error) {
            console.error('[LAB][RESULTADOS] Erro em buscarAtendimentosProgressivos:', error);
            throw error;
        }
    }

    async _processarLoteCandidatos(attendances, statusFilter, options = {}) {
        if (!attendances || attendances.length === 0) return [];
        const activeCategory = this._normalizeCategory(options?.categoria);
        const tenantId = options?.tenantId || null;
        const dateFrom = options?.dateFrom || null;
        const dateTo = options?.dateTo || null;
        const filterCollectionDate = recoletaDateEnabled() && Boolean(dateFrom || dateTo);

        const attendanceIds = attendances.map(a => a.id);
        const uniquePatientIds = [...new Set(attendances.map(a => a.patient_id).filter(Boolean))];

        const CHUNK_SIZE = 50;
        const PAGE_SIZE = 1000;

        // 1, 2 e 3 em paralelo: pacientes, solicitações de exames e resultados independem entre si
        const fetchPatientsBatch = async () => {
            if (uniquePatientIds.length === 0) return [];
            const promises = [];
            for (let i = 0; i < uniquePatientIds.length; i += CHUNK_SIZE) {
                const chunk = uniquePatientIds.slice(i, i + CHUNK_SIZE);
                let patChunkQuery = supabase
                    .from('lab_patients')
                    .select('*')
                    .in('id', chunk);
                if (tenantId) {
                    patChunkQuery = patChunkQuery.eq('tenant_id', tenantId);
                }
                promises.push(patChunkQuery);
            }
            const responses = await Promise.all(promises);
            const list = [];
            for (const { data: patChunk, error: errPatChunk } of responses) {
                if (errPatChunk) throw errPatChunk;
                if (patChunk) list.push(...patChunk);
            }
            return list;
        };

        const fetchSolicitacoesBatch = async () => {
            const seenSolicitacaoIds = new Set();
            const list = [];
            for (let i = 0; i < attendanceIds.length; i += CHUNK_SIZE) {
                const chunk = attendanceIds.slice(i, i + CHUNK_SIZE);
                let p = 0;
                let continuar = true;
                while (continuar) {
                    const pageFrom = p * PAGE_SIZE;
                    const pageTo = pageFrom + PAGE_SIZE - 1;
                    let solPageQuery = supabase
                        .from('lab_attendance_exams')
                        .select('id, attendance_id, exam_id, status')
                        .in('attendance_id', chunk);
                    if (tenantId) {
                        solPageQuery = solPageQuery.eq('tenant_id', tenantId);
                    }
                    const { data: pageData, error: errPage } = await solPageQuery
                        .order('id', { ascending: true })
                        .range(pageFrom, pageTo);
                    if (errPage) throw errPage;
                    const rows = pageData || [];
                    for (const row of rows) {
                        if (!seenSolicitacaoIds.has(row.id)) {
                            seenSolicitacaoIds.add(row.id);
                            list.push(row);
                        }
                    }
                    continuar = rows.length === PAGE_SIZE;
                    p++;
                }
            }
            return list;
        };

        const fetchResultsBatch = async () => {
            const seenResultIds = new Set();
            const list = [];
            for (let i = 0; i < attendanceIds.length; i += CHUNK_SIZE) {
                const chunk = attendanceIds.slice(i, i + CHUNK_SIZE);
                let p = 0;
                let continuar = true;
                while (continuar) {
                    const pageFrom = p * PAGE_SIZE;
                    const pageTo = pageFrom + PAGE_SIZE - 1;
                    let resPageQuery = supabase
                        .from('lab_results')
                        .select('id, attendance_id, attendance_exam_id, exam_id, status, collection_version, cancelled_by, cancelled_at, cancellation_reason' + (filterCollectionDate ? ',' + coletaRelation : ''))
                        .in('attendance_id', chunk);
                    if (tenantId) {
                        resPageQuery = resPageQuery.eq('tenant_id', tenantId);
                    }
                    const { data: pageData, error: errPage } = await resPageQuery
                        .order('id', { ascending: true })
                        .range(pageFrom, pageTo);
                    if (errPage) throw errPage;
                    const rows = pageData || [];
                    for (const row of rows) {
                        if (!seenResultIds.has(row.id)) {
                            seenResultIds.add(row.id);
                            list.push(row);
                        }
                    }
                    continuar = rows.length === PAGE_SIZE;
                    p++;
                }
            }
            return list;
        };

        const [allPatients, allSolicitacoes, allResults] = await Promise.all([
            fetchPatientsBatch(),
            fetchSolicitacoesBatch(),
            fetchResultsBatch()
        ]);
        const pacientesMap = Object.fromEntries(allPatients.map(p => [p.id, p]));

        // 3.1 Se houver categoria ativa, resolver códigos reais dos exames para filtrar com integridade
        let filteredSolicitacoes = allSolicitacoes;
        let filteredResults = allResults;
        if (activeCategory) {
            const uniqueExamIds = [
                ...new Set([
                    ...allSolicitacoes.map(s => s.exam_id),
                    ...allResults.map(r => r.exam_id)
                ].filter(Boolean))
            ];
            const examCodeById = {};
            for (let i = 0; i < uniqueExamIds.length; i += 100) {
                const chunk = uniqueExamIds.slice(i, i + 100);
                let exChunkQuery = supabase
                    .from('lab_exams')
                    .select('id, code')
                    .in('id', chunk);
                if (tenantId) {
                    exChunkQuery = exChunkQuery.eq('tenant_id', tenantId);
                }
                const { data: exChunk, error: errExChunk } = await exChunkQuery;
                if (errExChunk) throw errExChunk;
                if (exChunk) {
                    for (const ex of exChunk) {
                        examCodeById[ex.id] = ex.code;
                    }
                }
            }
            filteredSolicitacoes = allSolicitacoes.filter(s => matchesExamCategory(examCodeById[s.exam_id], activeCategory));
            filteredResults = allResults.filter(r => matchesExamCategory(examCodeById[r.exam_id], activeCategory));
        }

        // 4. Mapeamento de resultados por attendance_exam_id
        const resultadosByAEId = {};
        for (const r of filteredResults) {
            if (r.attendance_exam_id) {
                resultadosByAEId[r.attendance_exam_id] = r;
            }
        }

        // 5. Histórico de cancelamento apenas para resultados candidatos
        const candidateResultIds = [];
        for (const r of filteredResults) {
            if (String(r.status || '').toUpperCase() === 'CANCELADO') {
                candidateResultIds.push(r.id);
            }
        }
        for (const s of filteredSolicitacoes) {
            if (String(s.status || '').toUpperCase() === 'CANCELADO') {
                const r = resultadosByAEId[s.id];
                if (r && r.id) {
                    candidateResultIds.push(r.id);
                }
            }
        }

        const cancelActionHistorySet = new Set();
        if (candidateResultIds.length > 0) {
            const uniqueCandidateResultIds = [...new Set(candidateResultIds)];
            for (let i = 0; i < uniqueCandidateResultIds.length; i += CHUNK_SIZE) {
                const chunk = uniqueCandidateResultIds.slice(i, i + CHUNK_SIZE);
                const { data: histData, error: errHist } = await supabase
                    .from('lab_result_status_history')
                    .select('result_id, action')
                    .in('result_id', chunk)
                    .eq('action', 'CANCELAMENTO_EXAME');
                if (errHist) throw errHist;
                if (histData) {
                    for (const h of histData) {
                        cancelActionHistorySet.add(h.result_id);
                    }
                }
            }
        }

        // 6. Mapeamento e classificação dos atendimentos preservando índice 1-a-1 com `attendances`
        return attendances.map(att => {
            const paciente = pacientesMap[att.patient_id] || {};
            const allAttSolicitacoes = filteredSolicitacoes.filter(s => s.attendance_id === att.id);
            const allAttResults = filteredResults.filter(r => r.attendance_id === att.id);
            const attSolicitacoes = allAttSolicitacoes.filter(s => !filterCollectionDate || matchesCollectionDate(resultadosByAEId[s.id], att.attendance_date, dateFrom, dateTo));
            const attResults = allAttResults.filter(r => !filterCollectionDate || matchesCollectionDate(r, att.attendance_date, dateFrom, dateTo));
            if (filterCollectionDate && (allAttSolicitacoes.length || allAttResults.length) && !attSolicitacoes.length && !attResults.length) return null;

            // Se há categoria ativa e não há nenhum exame compatível neste atendimento, descartar da aba
            if (activeCategory && attSolicitacoes.length === 0 && attResults.length === 0) {
                return null;
            }

            let pendentes = 0;
            let digitados = 0;
            let conferidos = 0;
            let liberados = 0;
            let cancelados = 0;
            let revisao = 0;
            let aguardandoRecoleta = 0;

            const processedResultIds = new Set();

            for (const sol of attSolicitacoes) {
                const resultado = resultadosByAEId[sol.id] || null;
                if (resultado) {
                    processedResultIds.add(resultado.id);
                }

                const requestStatus = String(sol.status || '').toUpperCase();
                const resultStatus = resultado ? String(resultado.status || '').toUpperCase() : null;
                const hasCancelamentoExame = resultado ? cancelActionHistorySet.has(resultado.id) : false;

                // 1. Cancelamento consistente
                const ehCancelamentoConsistente = (
                    requestStatus === 'CANCELADO' &&
                    resultStatus === 'CANCELADO' &&
                    !!resultado?.cancelled_by &&
                    !!resultado?.cancelled_at &&
                    typeof resultado?.cancellation_reason === 'string' &&
                    resultado.cancellation_reason.trim() !== '' &&
                    hasCancelamentoExame
                );

                if (ehCancelamentoConsistente) {
                    cancelados++;
                    continue;
                }

                // 2. Registro legado / inconsistente para revisão
                const ehInconsistente = (
                    resultado === null ||
                    resultado === undefined ||
                    (resultStatus === 'CANCELADO' && requestStatus !== 'CANCELADO') ||
                    (requestStatus === 'CANCELADO' && resultStatus !== 'CANCELADO') ||
                    (
                        requestStatus === 'CANCELADO' &&
                        resultStatus === 'CANCELADO' &&
                        (
                            !resultado?.cancelled_by ||
                            !resultado?.cancelled_at ||
                            !resultado?.cancellation_reason ||
                            String(resultado?.cancellation_reason || '').trim() === '' ||
                            !hasCancelamentoExame
                        )
                    )
                );

                if (ehInconsistente) {
                    revisao++;
                    continue;
                }

                // 3. Exames ativos
                const effectiveStatus = resultStatus || requestStatus || 'PENDENTE';
                if (effectiveStatus === 'LIBERADO') liberados++;
                else if (effectiveStatus === 'CONFERIDO') conferidos++;
                else if (effectiveStatus === 'DIGITADO') digitados++;
                else if (recoletaDateEnabled() && effectiveStatus === 'AGUARDANDO_RECOLETA') aguardandoRecoleta++;
                else pendentes++;
            }

            for (const r of attResults) {
                if (!processedResultIds.has(r.id)) {
                    revisao++;
                }
            }

            const total = attSolicitacoes.length + attResults.filter(r => !processedResultIds.has(r.id)).length;
            
            let statusGeral = 'Em andamento';
            if (total === 0) {
                statusGeral = 'Sem exames';
            } else if (cancelados === total) {
                statusGeral = 'Cancelado';
            } else {
                const activeCount = pendentes + digitados + conferidos + liberados;
                if (aguardandoRecoleta > 0 && pendentes === 0 && digitados === 0 && conferidos === 0) {
                    statusGeral = 'Aguardando recoleta';
                } else if (activeCount === 0) {
                    statusGeral = cancelados > 0 ? 'Cancelado' : 'Em andamento';
                } else if (liberados === activeCount) {
                    statusGeral = 'Liberados';
                } else if (pendentes > 0) {
                    statusGeral = 'Em digitação';
                } else if (digitados > 0) {
                    statusGeral = 'Aguardando conferência';
                } else if (conferidos > 0) {
                    statusGeral = 'Conferidos';
                } else {
                    statusGeral = 'Outros';
                }
            }

            // Filtragem por STATUS se especificado
            if (statusFilter && statusFilter !== 'Todos') {
                const matches = (statusGeral === statusFilter) || (statusFilter === 'Cancelados' && statusGeral === 'Cancelado');
                if (!matches) return null;
            }

            return {
                ...att,
                pacienteNome: paciente.name || paciente.full_name || 'Paciente não encontrado',
                pacienteIdade: paciente.birth_date ? this.calculateAge(paciente.birth_date) : 'Não inf.',
                pacienteSexo: paciente.gender || paciente.sex || 'Não inf.',
                pacienteCns: paciente.cns || null,
                pacienteCpf: paciente.cpf || null,
                pacienteCodigo: paciente.code || null,
                pacienteNascimento: paciente.birth_date || null,
                medico: att.requesting_doctor || null,
                convenio: att.agreement || 'Não inf.',
                local_entrega: att.delivery_location || 'Central',
                examesTotal: total,
                examesPendentes: pendentes,
                examesDigitados: digitados,
                examesConferidos: conferidos,
                examesLiberados: liberados,
                examesCancelados: cancelados,
                examesRevisao: revisao,
                ...(recoletaDateEnabled() ? { examesAguardandoRecoleta: aguardandoRecoleta } : {}),
                statusGeral
            };
        });
    }

    async buscarAtendimentos(filtros = {}, options = {}) {
        return this.buscarAtendimentosProgressivos({
            filtros,
            cursor: typeof options === 'object' && options !== null ? (options.cursor || 0) : 0,
            limit: typeof options === 'object' && options !== null ? (options.pageSize || 20) : (typeof options === 'number' ? options : 20)
        });
    }

    async getResultadosPendentes(protocol = LaboratorioResultadosService.TEST_PROTOCOL, options = {}) {
        // Preserva compatibilidade com chamadas legadas por protocolo textual e suporta abertura exata por UUID + tenant
        const isObjectArg = protocol !== null && typeof protocol === 'object';
        const effectiveOptions = isObjectArg ? { ...protocol, ...(options || {}) } : (options || {});
        const protocolArg = isObjectArg
            ? (protocol.protocol || protocol.protocol_number || null)
            : protocol;

        const activeCategory = this._normalizeCategory(effectiveOptions?.categoria);
        const attendanceId = effectiveOptions?.attendanceId || effectiveOptions?.id || null;
        const tenantId = effectiveOptions?.tenantId || effectiveOptions?.tenant_id || null;

        console.debug('[LAB][RESULTADOS] Carregando detalhes do atendimento:', {
            attendanceId,
            protocol: protocolArg,
            tenantId,
            categoria: activeCategory
        });

        // 1. Buscar atendimento e resultados:
        //    Quando attendanceId (UUID) é conhecido, lab_attendances e lab_results são independentes e rodam em paralelo (Onda 1).
        let attendances = [];
        let results = [];
        let effectiveTenantId = tenantId;

        if (attendanceId) {
            let attQuery = supabase.from('lab_attendances').select('*').eq('id', attendanceId);
            let resQuery = supabase
                .from('lab_results')
                .select('*, lab_result_values(*)' + (recoletaDateEnabled() ? ',' + coletaRelation : ''))
                .eq('attendance_id', attendanceId);
            if (tenantId) {
                attQuery = attQuery.eq('tenant_id', tenantId);
                resQuery = resQuery.eq('tenant_id', tenantId);
            }

            const [attResp, resResp] = await Promise.all([attQuery, resQuery]);
            if (attResp.error) throw attResp.error;
            if (resResp.error) throw resResp.error;

            attendances = attResp.data || [];
            if (attendances.length === 0) return [];

            effectiveTenantId = tenantId || attendances[0]?.tenant_id || null;
            results = (resResp.data || []).filter(r => !effectiveTenantId || !r.tenant_id || r.tenant_id === effectiveTenantId);
        } else if (protocolArg) {
            let attQuery = supabase.from('lab_attendances').select('*').eq('protocol_number', protocolArg);
            if (tenantId) {
                attQuery = attQuery.eq('tenant_id', tenantId);
            }
            const { data: attData, error: errAtt } = await attQuery;
            if (errAtt) throw errAtt;
            attendances = attData || [];
            if (attendances.length === 0) return [];

            effectiveTenantId = tenantId || attendances[0]?.tenant_id || null;
            const attendanceIds = attendances.map(a => a.id);
            let resQuery = supabase
                .from('lab_results')
                .select('*, lab_result_values(*)' + (recoletaDateEnabled() ? ',' + coletaRelation : ''))
                .in('attendance_id', attendanceIds);
            if (effectiveTenantId) {
                resQuery = resQuery.eq('tenant_id', effectiveTenantId);
            }
            const { data: resultsData, error: errRes } = await resQuery;
            if (errRes) throw errRes;
            results = resultsData || [];
        } else {
            return [];
        }

        const patientIds = [...new Set(attendances.map(a => a.patient_id).filter(Boolean))];
        const examIds = [...new Set(results.map(r => r.exam_id).filter(Boolean))];

        // 2. Onda 2 em paralelo: pacientes, catálogo de exames, parâmetros, equipamentos e referências
        //    (os valores de lab_result_values já vieram na mesma consulta relacional de lab_results acima)
        const patientsPromise = patientIds.length > 0
            ? (() => {
                let q = supabase.from('lab_patients').select('*').in('id', patientIds);
                if (effectiveTenantId) q = q.eq('tenant_id', effectiveTenantId);
                return q;
            })()
            : Promise.resolve({ data: [], error: null });

        const examsPromise = examIds.length > 0
            ? (() => {
                let q = supabase.from('lab_exams').select('*, lab_exam_sectors(name)').in('id', examIds);
                if (effectiveTenantId) q = q.eq('tenant_id', effectiveTenantId);
                return q;
            })()
            : Promise.resolve({ data: [], error: null });

        const paramsPromise = examIds.length > 0
            ? (() => {
                let q = supabase.from('lab_exam_parameters').select('*').in('exam_id', examIds);
                if (effectiveTenantId) q = q.eq('tenant_id', effectiveTenantId);
                return q;
            })()
            : Promise.resolve({ data: [], error: null });

        const analyzersPromise = examIds.length > 0
            ? supabase.from('lab_exam_analyzers').select('*').in('exam_id', examIds).eq('is_active', true)
            : Promise.resolve({ data: [], error: null });

        const analyzerRefsPromise = examIds.length > 0
            ? supabase.from('lab_exam_analyzer_references').select('*').in('exam_id', examIds).eq('is_active', true)
            : Promise.resolve({ data: [], error: null });

        const [
            patientsResp,
            examsResp,
            paramsResp,
            analyzersResp,
            analyzerRefsResp
        ] = await Promise.all([
            patientsPromise,
            examsPromise,
            paramsPromise,
            analyzersPromise,
            analyzerRefsPromise
        ]);

        if (patientsResp.error) throw patientsResp.error;
        if (examsResp.error) throw examsResp.error;
        if (paramsResp.error) throw paramsResp.error;
        if (analyzersResp.error) throw analyzersResp.error;
        if (analyzerRefsResp.error) throw analyzerRefsResp.error;

        const patients = patientsResp.data || [];
        const exams = examsResp.data || [];
        const parameters = paramsResp.data || [];
        const examAnalyzers = analyzersResp.data || [];
        const examAnalyzerRefs = analyzerRefsResp.data || [];

        // Montar estrutura agregada
        const pacientesMap = Object.fromEntries((patients || []).map(p => [p.id, p]));
        const examesMap = Object.fromEntries((exams || []).map(e => [e.id, e]));
        const parametrosMap = Object.fromEntries((parameters || []).map(p => [p.id, p]));

        const combinedData = attendances.map(att => {
            const paciente = pacientesMap[att.patient_id] || {};
            // Carregar todos os exames do atendimento para visualização lateral completa
            const attendanceResults = results
                .filter(r => {
                    if (r.attendance_id !== att.id) return false;
                    if (!activeCategory) return true;
                    const exame = examesMap[r.exam_id];
                    return matchesExamCategory(exame?.code, activeCategory);
                })
                .map(r => {
                const { lab_result_values: embeddedResultValues, ...resultRow } = r;
                const exame = examesMap[resultRow.exam_id] || {};
                const defaultAnalyzer = exame.analyzer_name || null;

                // Equipamentos alternativos ativos para este exame
                const altAnalyzers = examAnalyzers
                    .filter(ea => ea.exam_id === resultRow.exam_id && ea.analyzer_name)
                    .map(ea => ea.analyzer_name.trim());

                // availableAnalyzers = equipamento padrão (se existir) + alternativos sem duplicidades
                const availableAnalyzers = [];
                if (defaultAnalyzer && defaultAnalyzer.trim()) {
                    availableAnalyzers.push(defaultAnalyzer.trim());
                }
                altAnalyzers.forEach(a => {
                    if (a && !availableAnalyzers.includes(a)) {
                        availableAnalyzers.push(a);
                    }
                });

                // Referências alternativas do exame
                const analyzerReferences = examAnalyzerRefs.filter(ref => ref.exam_id === resultRow.exam_id);

                const savedAnalyzer = resultRow.analyzer_name || null;
                const selectedAnalyzer = savedAnalyzer || defaultAnalyzer || null;

                // Juntar os valores preenchidos com a estrutura do parâmetro base
                let exameParams = parameters.filter(p => p.exam_id === resultRow.exam_id);
                // Ordenar por display_order (garantindo que se mantenha a ordem estrutural)
                exameParams.sort((a, b) => (a.display_order || 0) - (b.display_order || 0));

                const resultValores = Array.isArray(embeddedResultValues)
                    ? embeddedResultValues.filter(
                        v => !effectiveTenantId || !v.tenant_id || v.tenant_id === effectiveTenantId
                    )
                    : [];
                const resultValoresMap = Object.fromEntries(resultValores.map(v => [v.parameter_id, v]));

                const structuredValues = exameParams.map(param => {
                    const savedValue = resultValoresMap[param.id] || {};
                    const effectiveReferenceText =
                        savedValue.reference_text !== null &&
                        savedValue.reference_text !== undefined
                            ? savedValue.reference_text
                            : param.reference_text;

                    return {
                        ...param, // name, result_type, display_order, etc
                        value_id: savedValue.id || null,
                        result_id: resultRow.id,
                        parameter_id: param.id,
                        value_numeric: savedValue.value_numeric ?? null,
                        value_text: savedValue.value_text || '',
                        observation: savedValue.observation || '',
                        reference_text: effectiveReferenceText,
                        catalog_reference_text: param.reference_text
                    };
                });
                const resultEntry = {
                    ...resultRow,
                    ...(recoletaDateEnabled() ? { collection_date: collectionDateFromResult(resultRow, att.attendance_date) } : {}),
                    exameNome: exame.name || exame.code,
                    exameCodigo: exame.code,
                    exameSetor: exame.lab_exam_sectors?.name || 'OUTROS',
                    examePrintOrder: exame.print_order || 999,
                    requires_conference: exame.requires_conference || false,
                    defaultAnalyzer,
                    savedAnalyzer,
                    selectedAnalyzer,
                    availableAnalyzers,
                    analyzerReferences,
                    structuredValues
                };
                if (hasOwnCollectionVersion(resultRow)) {
                    resultEntry.collection_version = resultRow.collection_version;
                } else {
                    delete resultEntry.collection_version;
                }
                return resultEntry;
            });

            attendanceResults.sort((a, b) => a.examePrintOrder - b.examePrintOrder);

            return {
                ...att,
                pacienteNome: paciente.name || paciente.full_name || 'Paciente não encontrado',
                pacienteIdade: paciente.birth_date ? this.calculateAge(paciente.birth_date) : 'Não inf.',
                pacienteSexo: paciente.gender || paciente.sex || 'Não inf.',
                pacienteNascimento: paciente.birth_date || null,
                pacienteCodigo: paciente.code || null,
                resultados: attendanceResults
            };
        });

        console.log('[DEBUG] Exames montados para tela:', combinedData);
        return combinedData;
    }

    calculateAge(birthDateStr) {
        if (!birthDateStr) return '';
        const dateStr = String(birthDateStr).slice(0, 10);
        const parts = dateStr.split('-');
        if (parts.length < 3) return '';
        const year = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10);
        const day = parseInt(parts[2], 10);

        if (isNaN(year) || isNaN(month) || isNaN(day)) return '';

        const today = new Date();
        const currentYear = today.getFullYear();
        const currentMonth = today.getMonth() + 1;
        const currentDay = today.getDate();

        if (
            year > currentYear ||
            (year === currentYear && month > currentMonth) ||
            (year === currentYear && month === currentMonth && day > currentDay)
        ) {
            return '';
        }

        let years = currentYear - year;
        let months = currentMonth - month;
        let days = currentDay - day;

        if (days < 0) {
            months--;
        }

        if (months < 0) {
            years--;
            months += 12;
        }

        if (years < 0) return '';

        if (years >= 1) {
            return years === 1 ? '1 ano' : `${years} anos`;
        }

        if (months <= 0) {
            return '0 meses';
        }
        if (months === 1) {
            return '1 mês';
        }
        return `${months} meses`;
    }

    async salvarResultados(resultId, updatedValues, generalObservation = undefined, analyzerOptions = {}) {
        // updatedValues = array de objetos formatados no componente UI
        if (!resultId || !updatedValues || updatedValues.length === 0) return;

        // Proteção contra alteração acidental de exames já conferidos/liberados.
        // A reabertura deve acontecer antes, pela RPC específica.
        const { data: currentResult, error: currentResultError } = await supabase
            .from('lab_results')
            .select('status, tenant_id, typed_at, analyzer_name')
            .eq('id', resultId)
            .single();

        if (currentResultError) throw currentResultError;

        const currentStatus = String(currentResult?.status || '').trim().toUpperCase();
        if (!['PENDENTE', 'DIGITADO'].includes(currentStatus)) {
            throw new Error('Este exame precisa ser reaberto para correção antes de ser salvo.');
        }

        for (let i = 0; i < updatedValues.length; i++) {
            const v = updatedValues[i];
            
            const operation = v.value_id ? 'UPDATE' : 'INSERT';
            const normalizedValue = v.result_type === 'NUMERICO' && v.value_numeric !== '' && v.value_numeric !== null ? parseFloat(v.value_numeric) : v.value_text;



            try {
                const payload = {
                    updated_at: new Date().toISOString()
                };

                const isPCR = v._isPCRExam === true;
                const hasNumericOperator = v._hasNumericOperator === true || v._saveNumericAsText === true;

                if (v.result_type === 'NUMERICO' && !isPCR && !hasNumericOperator) {
                    payload.value_numeric = v.value_numeric !== '' && v.value_numeric !== null ? parseFloat(v.value_numeric) : null;
                    payload.value_text = null;
                } else {
                    payload.value_text = v.value_text;
                    payload.value_numeric = null;
                }
                
                payload.observation = v.observation;

                if (v.reference_text !== undefined) {
                    payload.reference_text = v.reference_text;
                }

                if (operation === 'INSERT') {
                    if (!v.parameter_id) {
                        throw new Error(`[ERRO ESTRUTURAL] parameter_id ausente para insert no parâmetro ${v.name}`);
                    }
                    
                    const insertPayload = {
                        ...payload,
                        tenant_id: currentResult.tenant_id,
                        result_id: resultId,
                        exam_id: v.exam_id,
                        parameter_id: v.parameter_id,
                        display_order: v.display_order,
                        parameter_code: v.parameter_code || v.code,
                        parameter_name: v.name,
                        result_type: v.result_type,
                        unit: v.unit,
                        reference_text: v.reference_text,
                        min_value: v.min_value,
                        max_value: v.max_value,
                        created_at: new Date().toISOString()
                    };
                    
                    const { error } = await supabase
                        .from('lab_result_values')
                        .insert([insertPayload]);
                    
                    if (error) throw error;
                } else {
                    const { error } = await supabase
                        .from('lab_result_values')
                        .update(payload)
                        .eq('id', v.value_id);
                    
                    if (error) throw error;
                }
            } catch (error) {
                console.error('[ERRO SALVANDO PARÂMETRO]', error);
                throw error;
            }
        }


        // 2. Atualiza lab_results para DIGITADO
        const updatePayload = { 
            status: 'DIGITADO',
            typed_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };
        if (generalObservation !== undefined) {
            updatePayload.general_observation = generalObservation;
        }

        const selectedAnalyzer = (analyzerOptions && typeof analyzerOptions === 'object')
            ? analyzerOptions.selectedAnalyzer
            : (typeof analyzerOptions === 'string' ? analyzerOptions : undefined);
        const isAnalyzerChanged = Boolean(analyzerOptions && typeof analyzerOptions === 'object' && analyzerOptions.isAnalyzerChanged);

        const isNovoPendente = currentStatus === 'PENDENTE' && !currentResult?.typed_at;
        const hasSavedAnalyzer = currentResult?.analyzer_name !== null && currentResult?.analyzer_name !== undefined;

        if (isNovoPendente) {
            // CASO A: resultado novo / pendente -> salva o equipamento selecionado (se fornecido)
            if (selectedAnalyzer !== undefined) {
                updatePayload.analyzer_name = selectedAnalyzer || null;
            }
        } else if (hasSavedAnalyzer) {
            // CASO B: resultado existente com analyzer_name já preenchido
            if (isAnalyzerChanged) {
                updatePayload.analyzer_name = selectedAnalyzer || null;
            } else {
                updatePayload.analyzer_name = currentResult.analyzer_name;
            }
        } else {
            // CASO C: resultado legado com analyzer_name NULL
            if (isAnalyzerChanged) {
                updatePayload.analyzer_name = selectedAnalyzer || null;
            } else {
                updatePayload.analyzer_name = null;
            }
        }

        const { data: resData, error: errUpdateResult } = await supabase
            .from('lab_results')
            .update(updatePayload)
            .eq('id', resultId)
            .select();
            
        if (errUpdateResult) throw errUpdateResult;
        
        return true;
    }

    async reabrirResultadoParaCorrecao(resultId) {
        if (!resultId) {
            throw new Error('Resultado não informado.');
        }

        const { data, error } = await supabase.rpc('reopen_lab_result_for_correction', {
            p_result_id: resultId
        });

        if (error) {
            const message = String(error.message || '').toLowerCase();

            if (error.code === '42501' || message.includes('permiss')) {
                throw new Error('Você não possui permissão para reabrir este resultado.');
            }

            if (message.includes('não está liberado') || message.includes('nao esta liberado')) {
                throw new Error('Este exame não está mais liberado. Atualize a tela e tente novamente.');
            }

            throw new Error('Não foi possível reabrir o exame para correção.');
        }

        return Array.isArray(data) ? data[0] : data;
    }

    /**
     * Gravação versionada de resultados via RPC `rpc_lab_save_result_versioned`.
     * A versão esperada (p_expected_collection_version) deve vir explicitamente do resultado carregado
     * (0 é válido; não usa fallback quando ausente e nunca consulta nova versão antes de salvar).
     */
    async salvarResultadosVersionado(
        resultIdOrParams,
        expectedCollectionVersion,
        updatedValues,
        generalObservation = undefined,
        analyzerOptions = {}
    ) {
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

        const rawValues = isObjArg
            ? (resultIdOrParams.p_values !== undefined ? resultIdOrParams.p_values : resultIdOrParams.values)
            : updatedValues;

        const normalizedValues = Array.isArray(rawValues)
            ? rawValues.map(normalizeValueItemForVersionedSave).filter(Boolean)
            : [];

        const normalizedOptions = isObjArg
            ? buildVersionedSaveOptions(
                resultIdOrParams.general_observation !== undefined
                    ? resultIdOrParams.general_observation
                    : resultIdOrParams.generalObservation,
                resultIdOrParams.p_options !== undefined
                    ? resultIdOrParams.p_options
                    : (resultIdOrParams.options !== undefined ? resultIdOrParams.options : resultIdOrParams)
            )
            : buildVersionedSaveOptions(generalObservation, analyzerOptions);

        const { data, error } = await supabase.rpc('rpc_lab_save_result_versioned', {
            p_result_id: resolvedResultId ?? null,
            p_expected_collection_version:
                resolvedExpectedVersion === undefined ? null : resolvedExpectedVersion,
            p_values: normalizedValues,
            p_options: normalizedOptions
        });

        if (error) {
            console.error('[LaboratorioResultadosService] Erro em rpc_lab_save_result_versioned:', error);
            throw error;
        }

        return data;
    }

    /**
     * Executa ação versionada no resultado (`CONFERIR`, `LIBERAR`, `REABRIR`) via `rpc_lab_result_action_versioned`.
     * A versão esperada (p_expected_collection_version) deve vir explicitamente do resultado carregado
     * (0 é válido; não usa fallback quando ausente e nunca consulta nova versão antes de gravar).
     */
    async executarAcaoResultadoVersionada(resultIdOrParams, expectedCollectionVersion, action) {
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
            console.error('[LaboratorioResultadosService] Erro em rpc_lab_result_action_versioned:', error);
            throw error;
        }

        return data;
    }

    async reabrirResultadoParaCorrecaoVersionado(resultIdOrParams, expectedCollectionVersion) {
        if (resultIdOrParams !== null && typeof resultIdOrParams === 'object') {
            return this.executarAcaoResultadoVersionada({
                ...resultIdOrParams,
                p_action: LAB_RESULT_VERSIONED_ACTIONS.REABRIR,
                action: LAB_RESULT_VERSIONED_ACTIONS.REABRIR
            });
        }
        return this.executarAcaoResultadoVersionada(
            resultIdOrParams,
            expectedCollectionVersion,
            LAB_RESULT_VERSIONED_ACTIONS.REABRIR
        );
    }

    async getVizinhoAttendance(currentAttendanceId, direction, options = {}) {
        if (!currentAttendanceId) return null;

        const normalizedDirection = String(direction || '').trim().toLowerCase();
        if (normalizedDirection !== 'prev' && normalizedDirection !== 'next') {
            throw new Error('Direção de navegação inválida. Use "prev" ou "next".');
        }

        const activeCategory = this._normalizeCategory(options?.categoria) || LAB_EXAM_CATEGORIES.GERAIS;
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
            p_context: 'RESULTADOS'
        });

        if (error) {
            console.error('[getVizinhoAttendance] Erro na RPC rpc_lab_get_adjacent_protocol:', error);
            throw error;
        }

        const row = Array.isArray(data) ? data[0] : data;
        if (!row || !row.attendance_id) return null;

        return {
            id: row.attendance_id,
            attendance_id: row.attendance_id,
            protocol_number: row.protocol_number
        };
    }

    async updateAttendanceOrigin(attendanceId, newOrigin) {
        if (!attendanceId) throw new Error('Atendimento não informado.');
        if (!newOrigin) throw new Error('Nova origem não informada.');

        const { data, error } = await supabase.rpc('rpc_lab_update_attendance_origin', {
            p_attendance_id: attendanceId,
            p_new_origin: newOrigin
        });

        if (error) {
            throw error;
        }

        return data;
    }

    }

export const laboratorioResultadosService = new LaboratorioResultadosService();
