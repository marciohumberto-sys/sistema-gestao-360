import { supabase } from '../../lib/supabase';

/**
 * Resolve a origem de atendimento autorizada para o usuário com perfil CONSULTA_UNIDADE
 * no escopo do tenant informado.
 *
 * @param {string} tenantId - ID do tenant ativo (tenantLink.tenant_id)
 * @returns {Promise<string>} Origem autorizada para consulta
 */
export async function resolverOrigemConsulta(tenantId) {
    const normalizedTenantId = typeof tenantId === 'string' ? tenantId.trim() : '';
    if (!normalizedTenantId) {
        throw new Error('Tenant inválido para consulta da unidade.');
    }

    const { data, error } = await supabase.rpc('rpc_lab_get_consultation_origin', {
        p_tenant_id: normalizedTenantId
    });

    if (error) {
        throw error;
    }

    let rawOrigin = null;
    if (typeof data === 'string') {
        rawOrigin = data;
    } else if (Array.isArray(data)) {
        if (data.length === 1) {
            const firstRow = data[0];
            rawOrigin = typeof firstRow === 'string'
                ? firstRow
                : (firstRow?.origin ?? firstRow?.attendance_origin ?? null);
        }
    } else if (data && typeof data === 'object') {
        rawOrigin = data.origin ?? data.attendance_origin ?? null;
    }

    const authorizedOrigin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
    if (!authorizedOrigin || authorizedOrigin.toLowerCase() === 'todos') {
        throw new Error('Origem de consulta da unidade inválida ou não autorizada.');
    }

    return authorizedOrigin;
}

export const laboratorioConsultaUnidadeService = {
    resolverOrigemConsulta
};
