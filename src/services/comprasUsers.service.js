import { supabase } from '../lib/supabase';
import { manageUserRequest, resolveUserLink } from './manageUserRequest';

export const getCurrentTenantId = async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Usuário não autenticado');

    const { data } = await supabase
        .from('user_tenants')
        .select('tenant_id')
        .eq('user_id', session.user.id)
        .eq('is_active', true)
        .single();

    if (!data) throw new Error('Tenant local não encontrado');
    return data.tenant_id;
};

/**
 * Resolve o ID da secretaria "Administração" (secretaria fixa do módulo Compras).
 */
export const getAdminSecretariatId = async () => {
    const { data } = await supabase
        .from('secretariats')
        .select('id')
        .ilike('name', 'administra%')
        .limit(1)
        .maybeSingle();
    return data?.id || null;
};

/**
 * Busca usuários do módulo COMPRAS.
 * Reutiliza a RPC get_farmacia_users_with_auth (que retorna todos os usuários
 * do tenant) e filtra client-side pelos escopos do módulo COMPRAS.
 * Isso evita depender de uma RPC específica inexistente.
 */
export const fetchComprasUsers = async (tenantId) => {
    const { data, error } = await supabase.rpc('get_compras_users_with_auth', {
        p_tenant_id: tenantId
    });

    if (error) {
        console.error('Erro ao buscar usuários do compras:', error);
        throw error;
    }

    if (!data) return [];

    return data.map(row => ({
        id: row.user_id,
        user_tenant_id: row.user_id,
        name: row.full_name || 'Usuário Sem Nome',
        email: row.email || '',
        profile: row.role || 'OPERADOR',
        status: row.is_active ? 'ATIVO' : 'INATIVO',
        secretariat_name: row.secretariat_name || 'Administração',
        secretariat_id: row.secretariat_id || null,
    }));
};

/**
 * Cria um usuário via Edge Function com provisionamento completo para o módulo COMPRAS.
 */
export const createComprasUser = async (tenantId, userData) => {
    const result = await manageUserRequest('POST', {
        email: userData.email, name: userData.name,
        role: userData.profile, is_active: userData.status === 'ATIVO',
        tenant_id: tenantId, module_key: 'COMPRAS', secretariat_name: 'Administração'
    });
    return { success: true, user_id: result.user_id };
};

/**
 * Atualiza um usuário via Edge Function com provisionamento completo para o módulo COMPRAS.
 */
export const updateComprasUser = async (userTenantId, userData) => {
    const link = await resolveUserLink(userTenantId);
    return manageUserRequest('PUT', {
        user_id: link.user_id, tenant_id: link.tenant_id, module_key: 'COMPRAS',
        email: userData.email, name: userData.name, role: userData.profile,
        is_active: userData.status === undefined ? undefined : userData.status === 'ATIVO',
        secretariat_name: 'Administração'
    });
};

/**
 * Alterna ativo/inativo no tenant.
 */
export const toggleComprasUserStatus = async (userTenantId, isActive) => {
    const link = await resolveUserLink(userTenantId);
    await manageUserRequest('PATCH', { action: 'set_user_status', user_id: link.user_id,
        tenant_id: link.tenant_id, module_key: 'COMPRAS', is_active: isActive });
    return true;
};

/**
 * Remove usuário via Edge Function.
 */
export const deleteComprasUser = async (user) => {
    const link = await resolveUserLink(user.user_id || user.auth_user_id || user.id || user.user_tenant_id);
    await manageUserRequest('DELETE', { user_id: link.user_id, tenant_id: link.tenant_id, module_key: 'COMPRAS' });
    return true;
};
