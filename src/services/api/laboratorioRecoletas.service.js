import { supabase } from '../../lib/supabase';

/**
 * Extrai o argumento do objeto de entrada preservando valores falsy válidos (como 0 e '').
 * Retorna null apenas quando nenhuma das chaves informadas está definida (undefined).
 */
function resolveArg(input, ...keys) {
    if (!input || typeof input !== 'object') return null;
    for (const key of keys) {
        if (input[key] !== undefined) {
            return input[key];
        }
    }
    return null;
}

export class LaboratorioRecoletasService {
    /**
     * Solicita a recoleta de um exame do atendimento.
     * A versão esperada da coleta (p_expected_collection_version) deve ser recebida como argumento
     * (0 é válido) e nunca consultada novamente no momento da gravação.
     */
    async solicitarRecoleta(params = {}) {
        try {
            const payload = {
                p_attendance_exam_id: resolveArg(
                    params,
                    'p_attendance_exam_id',
                    'attendanceExamId',
                    'attendance_exam_id'
                ),
                p_expected_collection_version: resolveArg(
                    params,
                    'p_expected_collection_version',
                    'expectedCollectionVersion',
                    'expected_collection_version'
                ),
                p_reason: resolveArg(params, 'p_reason', 'reason'),
                p_origin_stage: resolveArg(
                    params,
                    'p_origin_stage',
                    'originStage',
                    'origin_stage'
                ),
                p_notes: resolveArg(params, 'p_notes', 'notes')
            };

            const { data, error } = await supabase.rpc(
                'rpc_lab_request_exam_recollection',
                payload
            );

            if (error) throw error;
            return data;
        } catch (error) {
            console.error(
                '[LaboratorioRecoletasService] Erro em rpc_lab_request_exam_recollection:',
                error
            );
            throw error;
        }
    }

    /**
     * Registra a realização de uma recoleta solicitada.
     * A versão esperada da coleta (p_expected_collection_version) deve ser recebida como argumento
     * (0 é válido) e nunca consultada novamente no momento da gravação.
     */
    async registrarRecoleta(params = {}) {
        try {
            const payload = {
                p_recollection_id: resolveArg(
                    params,
                    'p_recollection_id',
                    'recollectionId',
                    'recollection_id'
                ),
                p_expected_collection_version: resolveArg(
                    params,
                    'p_expected_collection_version',
                    'expectedCollectionVersion',
                    'expected_collection_version'
                ),
                p_collection_date: resolveArg(
                    params,
                    'p_collection_date',
                    'collectionDate',
                    'collection_date'
                ),
                p_collection_time: resolveArg(
                    params,
                    'p_collection_time',
                    'collectionTime',
                    'collection_time'
                ),
                p_notes: resolveArg(params, 'p_notes', 'notes')
            };

            const { data, error } = await supabase.rpc(
                'rpc_lab_register_exam_recollection',
                payload
            );

            if (error) throw error;
            return data;
        } catch (error) {
            console.error(
                '[LaboratorioRecoletasService] Erro em rpc_lab_register_exam_recollection:',
                error
            );
            throw error;
        }
    }

    /**
     * Lista recoletas de exames filtradas por tenant e critérios opcionais com paginação.
     */
    async listarRecoletas(params = {}) {
        try {
            const payload = {
                p_tenant_id: resolveArg(params, 'p_tenant_id', 'tenantId', 'tenant_id'),
                p_status: resolveArg(params, 'p_status', 'status'),
                p_patient_id: resolveArg(params, 'p_patient_id', 'patientId', 'patient_id'),
                p_attendance_exam_id: resolveArg(
                    params,
                    'p_attendance_exam_id',
                    'attendanceExamId',
                    'attendance_exam_id'
                ),
                p_offset: resolveArg(params, 'p_offset', 'offset'),
                p_limit: resolveArg(params, 'p_limit', 'limit')
            };

            const { data, error } = await supabase.rpc(
                'rpc_lab_list_exam_recollections',
                payload
            );

            if (error) throw error;
            return data;
        } catch (error) {
            console.error(
                '[LaboratorioRecoletasService] Erro em rpc_lab_list_exam_recollections:',
                error
            );
            throw error;
        }
    }

    /**
     * Encerra/cancela uma solicitação de recoleta aberta.
     * A versão esperada da coleta (p_expected_collection_version) deve ser recebida como argumento
     * (0 é válido) e nunca consultada novamente no momento da gravação.
     */
    async encerrarRecoleta(params = {}) {
        try {
            const payload = {
                p_recollection_id: resolveArg(
                    params,
                    'p_recollection_id',
                    'recollectionId',
                    'recollection_id'
                ),
                p_expected_collection_version: resolveArg(
                    params,
                    'p_expected_collection_version',
                    'expectedCollectionVersion',
                    'expected_collection_version'
                ),
                p_reason: resolveArg(params, 'p_reason', 'reason')
            };

            const { data, error } = await supabase.rpc(
                'rpc_lab_close_exam_recollection',
                payload
            );

            if (error) throw error;
            return data;
        } catch (error) {
            console.error(
                '[LaboratorioRecoletasService] Erro em rpc_lab_close_exam_recollection:',
                error
            );
            throw error;
        }
    }
}

export const laboratorioRecoletasService = new LaboratorioRecoletasService();
