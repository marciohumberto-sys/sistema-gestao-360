import { supabase as defaultSupabaseClient } from '../../lib/supabase';

export const BPA_CODES = {
    AUR: '0202010120',
    BIL: '0202010201',
    HDL: '0202010279',
    LDL: '0202010287',
    COL: '0202010295',
    CRE: '0202010317',
    GLI: '0202010473',
    GPP: '0202010473',
    TGO: '0202010643',
    TGP: '0202010651',
    TRI: '0202010678',
    URE: '0202010694',
    B12: '0202010708',
    TC: '0202020070',
    TS: '0202020096',
    TPI: '0202031209',
    BHCG: '0202060217',
    TAP: '0202020142',
    VHS: '0202020150',
    HEMO: '0202020380',
    LATEX: '0202030075',
    PCR: '0202030202',
    HIV: '0202030300',
    ASO: '0202030474',
    ASLO: '0202030474',
    HCV: '0202030679',
    HBSAG: '0202030970',
    TROPONINA: '0202031209',
    PAR: '0202040127',
    URI: '0202050017',
    TSH: '0202060250',
    T4: '0202060373',
    T4L: '0202060381'
};

export function getBpaCode(code) {
    if (!code) return '-';
    const normalized = String(code).trim().toUpperCase();
    return BPA_CODES[normalized] || '-';
}

/**
 * Isola exclusivamente os filtros aplicáveis à aba ativa, impedindo que
 * filtros ocultos preenchidos em outras abas interfiram na consulta atual.
 */
export function resolveTabFilters(activeTab, formFilters = {}) {
    const dataInicial = typeof formFilters.dataInicial === 'string' ? formFilters.dataInicial.trim() : '';
    const dataFinal = typeof formFilters.dataFinal === 'string' ? formFilters.dataFinal.trim() : '';
    const rawOrigem = typeof formFilters.origem === 'string' ? formFilters.origem.trim() : 'Todas';
    const attendance_origin = rawOrigem && rawOrigem !== 'Todas' ? rawOrigem : '';

    const supportsPatientAndExamFilters = activeTab !== 'origem' && activeTab !== 'medico';

    const patient_code = supportsPatientAndExamFilters && formFilters.codigo !== undefined && formFilters.codigo !== null
        ? String(formFilters.codigo).trim()
        : '';

    const exam_id = supportsPatientAndExamFilters && typeof formFilters.exame === 'string'
        ? formFilters.exame.trim()
        : '';

    return {
        dataInicial,
        dataFinal,
        origem: rawOrigem || 'Todas',
        attendance_origin,
        patient_code,
        exam_id
    };
}

export function buildPeriodoReport(attendances = []) {
    const rows = Array.isArray(attendances) ? attendances : [];
    let totalExames = 0;
    for (const att of rows) {
        totalExames += (att?.examesList?.length || 0);
    }
    return {
        rows,
        totalRegistros: rows.length,
        totalExames
    };
}

export function buildExamesReport(attendances = [], examId = '') {
    const source = Array.isArray(attendances) ? attendances : [];
    const targetExamId = typeof examId === 'string' ? examId.trim() : '';
    const rows = [];

    for (const att of source) {
        const exames = att?.examesList || [];
        for (const ex of exames) {
            if (targetExamId && ex.id !== targetExamId) continue;
            rows.push({
                ...att,
                exameUnico: ex.code,
                exameUnicoName: ex.name
            });
        }
    }

    const distinctPatientsCount = new Set(rows.map(a => a.pacienteCodigo)).size;

    return {
        rows,
        totalRegistros: rows.length,
        distinctPatientsCount
    };
}

export function buildOrigemReport(attendances = []) {
    const source = Array.isArray(attendances) ? attendances : [];
    const examCounts = {};
    const globalPatientsSet = new Set();

    for (const att of source) {
        if (att?.pacienteCodigo && Array.isArray(att?.examesList) && att.examesList.length > 0) {
            globalPatientsSet.add(att.pacienteCodigo);
        }

        const exames = att?.examesBrutos || att?.examesList || [];
        for (const ex of exames) {
            if (!ex?.code) continue;
            if (!examCounts[ex.code]) {
                examCounts[ex.code] = {
                    codigo_bpa: getBpaCode(ex.code),
                    exame: ex.code,
                    descricao: ex.name,
                    quantidade: 0,
                    distinctPatients: new Set(),
                    sortOrder: ex.print_order || 999
                };
            }
            examCounts[ex.code].quantidade += 1;
            if (att?.pacienteCodigo) {
                examCounts[ex.code].distinctPatients.add(att.pacienteCodigo);
            }
        }
    }

    const rows = Object.values(examCounts)
        .map(item => ({
            codigo_bpa: item.codigo_bpa,
            exame: item.exame,
            descricao: item.descricao,
            quantidade: item.quantidade,
            pacientes: item.distinctPatients.size,
            sortOrder: item.sortOrder
        }))
        .sort((a, b) => {
            if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
            return String(a.exame || '').localeCompare(String(b.exame || ''));
        });

    const totalExamesOrigem = rows.reduce((acc, curr) => acc + curr.quantidade, 0);

    return {
        rows,
        totalExamesOrigem,
        distinctPatientsOrigem: globalPatientsSet.size
    };
}

export function buildMedicoReport(attendances = []) {
    const source = Array.isArray(attendances) ? attendances : [];
    const examCounts = {};

    for (const att of source) {
        const exames = att?.examesBrutos || att?.examesList || [];
        const doctorName = att?.requesting_doctor || 'NÃO INFORMADO';
        const doctorCrm = att?.requesting_doctor_crm || '---';

        for (const ex of exames) {
            if (!ex?.code) continue;
            const key = `${doctorName}|${doctorCrm}|${ex.code}`;
            if (!examCounts[key]) {
                examCounts[key] = {
                    medico: doctorName,
                    crm: doctorCrm,
                    codigo: ex.code,
                    exame: ex.name,
                    quantidade: 0
                };
            }
            examCounts[key].quantidade += 1;
        }
    }

    const rows = Object.values(examCounts).sort((a, b) => {
        const medicoA = a.medico === 'NÃO INFORMADO' ? 'ZZZ' : a.medico;
        const medicoB = b.medico === 'NÃO INFORMADO' ? 'ZZZ' : b.medico;
        if (medicoA !== medicoB) return medicoA.localeCompare(medicoB);
        if (b.quantidade !== a.quantidade) return b.quantidade - a.quantidade;
        return String(a.exame || '').localeCompare(String(b.exame || ''));
    });

    const totalExamesMedico = rows.reduce((acc, curr) => acc + curr.quantidade, 0);
    const distinctMedicosCount = new Set(rows.map(m => m.medico)).size;

    return {
        rows,
        totalExamesMedico,
        distinctMedicosCount
    };
}

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_PAGE_SIZE = 500;
const DEFAULT_CHUNK_SIZE = 100;

function chunkArray(items, size = DEFAULT_CHUNK_SIZE) {
    const chunks = [];
    const step = Math.max(1, size);
    for (let i = 0; i < items.length; i += step) {
        chunks.push(items.slice(i, i + step));
    }
    return chunks;
}

function formatQueryError(contextMessage, error) {
    const detail = error?.message || (typeof error === 'string' ? error : 'Erro desconhecido na consulta.');
    const wrapped = new Error(`${contextMessage}: ${detail}`);
    wrapped.cause = error;
    return wrapped;
}

export class LaboratorioRelatoriosService {
    constructor({ supabaseClient = defaultSupabaseClient } = {}) {
        this.supabase = supabaseClient;
    }

    /**
     * Obtém o tenant ativo a partir do contexto de autenticação já carregado
     * ou resolvendo via sessão autenticada + vínculo ativo em user_tenants.
     */
    async resolveActiveTenantId(explicitTenantId = null) {
        if (explicitTenantId !== null && explicitTenantId !== undefined) {
            const cleaned = String(explicitTenantId).trim();
            if (cleaned) return cleaned;
        }

        const { data: sessionData, error: sessionError } = await this.supabase.auth.getSession();
        if (sessionError) {
            throw formatQueryError('Falha ao verificar a sessão do usuário', sessionError);
        }

        const userId = sessionData?.session?.user?.id;
        if (!userId) {
            throw new Error('Usuário não autenticado. Faça login novamente para consultar os relatórios.');
        }

        const { data: tenantLink, error: tenantError } = await this.supabase
            .from('user_tenants')
            .select('tenant_id')
            .eq('user_id', userId)
            .eq('is_active', true)
            .single();

        if (tenantError) {
            throw formatQueryError('Não foi possível identificar o tenant ativo do usuário', tenantError);
        }

        const resolvedTenantId = tenantLink?.tenant_id ? String(tenantLink.tenant_id).trim() : '';
        if (!resolvedTenantId) {
            throw new Error('Nenhum vínculo de tenant ativo foi encontrado para o usuário autenticado.');
        }

        return resolvedTenantId;
    }

    /**
     * Paginação determinística por chave primária (keyset pagination: id > lastId, ORDER BY id ASC),
     * evitando duplicidade na borda das páginas e eliminando truncamento silencioso do PostgREST.
     */
    async _fetchAllKeysetPages(buildQueryFn, { pageSize = DEFAULT_PAGE_SIZE, errorContext = 'Erro ao consultar dados' } = {}) {
        const effectivePageSize = Math.min(1000, Math.max(1, parseInt(pageSize, 10) || DEFAULT_PAGE_SIZE));
        const collected = [];
        const seenIds = new Set();
        let lastId = null;
        let hasMore = true;

        while (hasMore) {
            let query = buildQueryFn();
            if (lastId !== null) {
                query = query.gt('id', lastId);
            }
            query = query.order('id', { ascending: true }).range(0, effectivePageSize - 1);

            const { data, error } = await query;
            if (error) {
                throw formatQueryError(errorContext, error);
            }

            const rows = Array.isArray(data) ? data : [];
            if (rows.length === 0) {
                break;
            }

            for (const row of rows) {
                if (row?.id && !seenIds.has(row.id)) {
                    seenIds.add(row.id);
                    collected.push(row);
                }
            }

            const nextLastId = rows[rows.length - 1]?.id ?? null;
            if (!nextLastId || nextLastId === lastId || rows.length < effectivePageSize) {
                hasMore = false;
            } else {
                lastId = nextLastId;
            }
        }

        return collected;
    }

    async listarExamesFiltro({ tenantId = null, apenasAtivos = true, pageSize = DEFAULT_PAGE_SIZE } = {}) {
        const activeTenantId = await this.resolveActiveTenantId(tenantId);

        const rows = await this._fetchAllKeysetPages(
            () => {
                let query = this.supabase
                    .from('lab_exams')
                    .select('id, tenant_id, code, name, print_order, is_active')
                    .eq('tenant_id', activeTenantId);

                if (apenasAtivos) {
                    query = query.eq('is_active', true);
                }
                return query;
            },
            {
                pageSize,
                errorContext: 'Falha ao carregar catálogo de exames para filtro'
            }
        );

        return rows
            .filter(row => !row.tenant_id || row.tenant_id === activeTenantId)
            .map(row => ({
                id: row.id,
                code: row.code,
                name: row.name,
                print_order: row.print_order || 999
            }))
            .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
    }

    async _buscarPacientesPorCodigo(activeTenantId, patientCode, pageSize) {
        const rows = await this._fetchAllKeysetPages(
            () => this.supabase
                .from('lab_patients')
                .select('id, tenant_id, code, full_name, birth_date, sex, cpf, cns')
                .eq('tenant_id', activeTenantId)
                .eq('code', patientCode),
            {
                pageSize,
                errorContext: 'Falha ao consultar paciente pelo código informado'
            }
        );

        return rows.filter(row => !row.tenant_id || row.tenant_id === activeTenantId);
    }

    async _buscarPacientesPorIds(activeTenantId, patientIds, { pageSize, chunkSize }) {
        if (!patientIds || patientIds.length === 0) return [];
        const chunks = chunkArray(patientIds, chunkSize);
        const allPatients = [];

        for (const chunk of chunks) {
            const rows = await this._fetchAllKeysetPages(
                () => this.supabase
                    .from('lab_patients')
                    .select('id, tenant_id, code, full_name, birth_date, sex, cpf, cns')
                    .eq('tenant_id', activeTenantId)
                    .in('id', chunk),
                {
                    pageSize,
                    errorContext: 'Falha ao carregar dados dos pacientes dos atendimentos'
                }
            );
            for (const row of rows) {
                if (!row.tenant_id || row.tenant_id === activeTenantId) {
                    allPatients.push(row);
                }
            }
        }

        return allPatients;
    }

    async _buscarExamesVinculadosPorAtendimentos(activeTenantId, attendanceIds, { pageSize, chunkSize }) {
        if (!attendanceIds || attendanceIds.length === 0) return [];
        const chunks = chunkArray(attendanceIds, chunkSize);
        const allAttendanceExams = [];

        for (const chunk of chunks) {
            const rows = await this._fetchAllKeysetPages(
                () => this.supabase
                    .from('lab_attendance_exams')
                    .select('id, tenant_id, attendance_id, exam_id')
                    .eq('tenant_id', activeTenantId)
                    .in('attendance_id', chunk),
                {
                    pageSize,
                    errorContext: 'Falha ao carregar exames vinculados aos atendimentos'
                }
            );
            for (const row of rows) {
                if (!row.tenant_id || row.tenant_id === activeTenantId) {
                    allAttendanceExams.push(row);
                }
            }
        }

        return allAttendanceExams;
    }

    async _buscarCatalogoExamesPorIds(activeTenantId, examIds, { pageSize, chunkSize }) {
        if (!examIds || examIds.length === 0) return [];
        const chunks = chunkArray(examIds, chunkSize);
        const allExams = [];

        for (const chunk of chunks) {
            const rows = await this._fetchAllKeysetPages(
                () => this.supabase
                    .from('lab_exams')
                    .select('id, tenant_id, code, name, print_order')
                    .eq('tenant_id', activeTenantId)
                    .in('id', chunk),
                {
                    pageSize,
                    errorContext: 'Falha ao carregar definições dos exames'
                }
            );
            for (const row of rows) {
                if (!row.tenant_id || row.tenant_id === activeTenantId) {
                    allExams.push(row);
                }
            }
        }

        return allExams;
    }

    /**
     * Consulta completa e determinística dos atendimentos para Relatórios,
     * totalmente desvinculada da fila operacional de Resultados.
     */
    async buscarAtendimentosRelatorio({
        filtros = {},
        tenantId = null,
        pageSize = DEFAULT_PAGE_SIZE,
        chunkSize = DEFAULT_CHUNK_SIZE
    } = {}) {
        const activeTenantId = await this.resolveActiveTenantId(tenantId);

        const dataInicial = typeof filtros.dataInicial === 'string' ? filtros.dataInicial.trim() : '';
        const dataFinal = typeof filtros.dataFinal === 'string' ? filtros.dataFinal.trim() : '';
        const rawOrigin = typeof (filtros.attendance_origin ?? filtros.origem) === 'string'
            ? String(filtros.attendance_origin ?? filtros.origem).trim()
            : '';
        const attendanceOrigin = rawOrigin && rawOrigin !== 'Todas' ? rawOrigin : '';
        const patientCode = filtros.patient_code !== undefined && filtros.patient_code !== null
            ? String(filtros.patient_code).trim()
            : (filtros.codigo !== undefined && filtros.codigo !== null ? String(filtros.codigo).trim() : '');
        const examId = typeof (filtros.exam_id ?? filtros.exame) === 'string'
            ? String(filtros.exam_id ?? filtros.exame).trim()
            : '';

        if (dataInicial && !DATE_ONLY_REGEX.test(dataInicial)) {
            throw new Error('Data inicial inválida. Utilize o formato AAAA-MM-DD.');
        }
        if (dataFinal && !DATE_ONLY_REGEX.test(dataFinal)) {
            throw new Error('Data final inválida. Utilize o formato AAAA-MM-DD.');
        }
        if (dataInicial && dataFinal && dataInicial > dataFinal) {
            throw new Error('A data inicial não pode ser maior que a data final.');
        }

        const effectiveDateFrom = dataInicial || null;
        const effectiveDateTo = dataFinal || dataInicial || null;

        // 1. Se houver filtro por código do paciente, resolver os IDs correspondentes no tenant ativo
        const patientsById = new Map();
        let filteredPatientIds = null;

        if (patientCode) {
            const matchedPatients = await this._buscarPacientesPorCodigo(activeTenantId, patientCode, pageSize);
            if (matchedPatients.length === 0) {
                return [];
            }
            filteredPatientIds = [];
            for (const pat of matchedPatients) {
                patientsById.set(pat.id, pat);
                filteredPatientIds.push(pat.id);
            }
        }

        // 2. Consultar lab_attendances com paginação determinística (keyset por id ASC) e tenant explícito
        const attendanceSelect = examId
            ? 'id, tenant_id, patient_id, protocol_number, attendance_date, attendance_time, attendance_origin, requesting_doctor, requesting_doctor_crm, lab_attendance_exams!inner(exam_id, tenant_id)'
            : 'id, tenant_id, patient_id, protocol_number, attendance_date, attendance_time, attendance_origin, requesting_doctor, requesting_doctor_crm';

        const patientIdGroups = filteredPatientIds ? chunkArray(filteredPatientIds, chunkSize) : [null];
        const rawAttendancesMap = new Map();

        for (const patIdChunk of patientIdGroups) {
            const batchRows = await this._fetchAllKeysetPages(
                () => {
                    let query = this.supabase
                        .from('lab_attendances')
                        .select(attendanceSelect)
                        .eq('tenant_id', activeTenantId);

                    if (effectiveDateFrom) {
                        query = query.gte('attendance_date', effectiveDateFrom);
                    }
                    if (effectiveDateTo) {
                        query = query.lte('attendance_date', effectiveDateTo);
                    }
                    if (attendanceOrigin) {
                        query = query.eq('attendance_origin', attendanceOrigin);
                    }
                    if (patIdChunk) {
                        query = query.in('patient_id', patIdChunk);
                    }
                    if (examId) {
                        query = query
                            .eq('lab_attendance_exams.tenant_id', activeTenantId)
                            .eq('lab_attendance_exams.exam_id', examId);
                    }

                    return query;
                },
                {
                    pageSize,
                    errorContext: 'Falha ao consultar atendimentos do período'
                }
            );

            for (const row of batchRows) {
                if (row.tenant_id && row.tenant_id !== activeTenantId) continue;
                const { lab_attendance_exams: _ignoredJoin, ...cleanAtt } = row;
                if (!rawAttendancesMap.has(cleanAtt.id)) {
                    rawAttendancesMap.set(cleanAtt.id, cleanAtt);
                }
            }
        }

        const attendances = Array.from(rawAttendancesMap.values());
        if (attendances.length === 0) {
            return [];
        }

        // 3. Buscar em paralelo lab_patients faltantes e lab_attendance_exams dos atendimentos encontrados
        const attendanceIds = attendances.map(a => a.id);
        const missingPatientIds = [...new Set(
            attendances
                .map(a => a.patient_id)
                .filter(id => Boolean(id) && !patientsById.has(id))
        )];

        const [fetchedPatients, attendanceExamRows] = await Promise.all([
            this._buscarPacientesPorIds(activeTenantId, missingPatientIds, { pageSize, chunkSize }),
            this._buscarExamesVinculadosPorAtendimentos(activeTenantId, attendanceIds, { pageSize, chunkSize })
        ]);

        for (const pat of fetchedPatients) {
            patientsById.set(pat.id, pat);
        }

        // 4. Buscar catálogo de exames (lab_exams) correspondente aos exam_id vinculados
        const uniqueExamIds = [...new Set(attendanceExamRows.map(r => r.exam_id).filter(Boolean))];
        const examRows = await this._buscarCatalogoExamesPorIds(activeTenantId, uniqueExamIds, { pageSize, chunkSize });
        const examsById = new Map(examRows.map(ex => [ex.id, ex]));

        // 5. Agrupar solicitações por atendimento preservando ordem determinística de lab_attendance_exams.id
        const examRowsByAttendanceId = new Map();
        for (const ae of attendanceExamRows) {
            if (!examRowsByAttendanceId.has(ae.attendance_id)) {
                examRowsByAttendanceId.set(ae.attendance_id, []);
            }
            examRowsByAttendanceId.get(ae.attendance_id).push(ae);
        }

        // 6. Montar registros preservando integralmente os campos e regras de contabilização da página
        let enrichedAttendances = attendances.map(att => {
            const paciente = patientsById.get(att.patient_id) || {};
            const aeRows = examRowsByAttendanceId.get(att.id) || [];

            const examesBrutos = [];
            const uniqueExamsMap = new Map();

            for (const ae of aeRows) {
                const catalogExam = examsById.get(ae.exam_id);
                if (!catalogExam) continue;

                const examEntry = {
                    id: catalogExam.id,
                    code: catalogExam.code,
                    name: catalogExam.name,
                    print_order: catalogExam.print_order || 999
                };
                examesBrutos.push(examEntry);

                if (!uniqueExamsMap.has(examEntry.code)) {
                    const isHemo = String(examEntry.code || '').toUpperCase() === 'HEMO';
                    const sortOrder = isHemo ? -999 : examEntry.print_order;
                    uniqueExamsMap.set(examEntry.code, { ...examEntry, sortOrder });
                }
            }

            const examesList = Array.from(uniqueExamsMap.values()).sort((a, b) => a.sortOrder - b.sortOrder);

            return {
                ...att,
                pacienteNome: paciente.full_name || paciente.name || 'Paciente não encontrado',
                pacienteCodigo: paciente.code || null,
                pacienteNascimento: paciente.birth_date || null,
                pacienteSexo: paciente.sex || paciente.gender || 'Não inf.',
                pacienteCpf: paciente.cpf || null,
                pacienteCns: paciente.cns || null,
                medico: att.requesting_doctor || null,
                examesBrutos,
                examesList
            };
        });

        if (examId) {
            enrichedAttendances = enrichedAttendances.filter(att =>
                (att.examesList || []).some(ex => ex.id === examId)
            );
        }

        // Ordenação: Data (DESC) -> Código do Paciente (ASC) -> ID do Atendimento (ASC)
        enrichedAttendances.sort((a, b) => {
            const dateA = a.attendance_date || '';
            const dateB = b.attendance_date || '';
            if (dateA !== dateB) return dateB.localeCompare(dateA);
            const codeA = a.pacienteCodigo || '';
            const codeB = b.pacienteCodigo || '';
            const codeCmp = codeA.localeCompare(codeB);
            if (codeCmp !== 0) return codeCmp;
            return String(a.id || '').localeCompare(String(b.id || ''));
        });

        return enrichedAttendances;
    }
}

export const laboratorioRelatoriosService = new LaboratorioRelatoriosService();
