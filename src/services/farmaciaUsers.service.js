import { supabase } from '../lib/supabase';
import { manageUserRequest, resolveUserLink, resolveFarmaciaUnits } from './manageUserRequest';

export const getCurrentTenantId = async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error("Usuário não autenticado");

    const { data } = await supabase
        .from('user_tenants')
        .select('tenant_id')
        .eq('user_id', session.user.id)
        .eq('is_active', true)
        .single();
        
    if (!data) throw new Error("Tenant local não encontrado");
    return data.tenant_id;
};

/**
 * Busca a lista consolidade de usuários vinculados ao módulo FARMACIA.
 */
export const fetchFarmaciaUsers = async (tenantId, allowedUnitNames = null, useActiveScopesOnly = false) => {
    // 1. Obter ID do módulo FARMACIA
    const { data: moduleData, error: moduleError } = await supabase
        .from('system_modules')
        .select('id')
        .eq('key', 'FARMACIA')
        .maybeSingle();

    if (useActiveScopesOnly && (moduleError || !moduleData)) {
        throw moduleError || new Error('Módulo Farmácia não encontrado.');
    }
    if (!moduleData) return [];

    // 2. Buscar IDs de usuários que possuem escopo no módulo FARMACIA
    const { data: scopeData, error: scopeError } = await supabase
        .from('user_access_scopes')
        .select('user_id, unit_id, units(name)')
        .eq('tenant_id', tenantId)
        .eq('module_id', moduleData.id)
        .eq('is_active', true);

    if (useActiveScopesOnly && scopeError) throw scopeError;

    const farmaciaUserIds = scopeData ? Array.from(new Set(scopeData.map(s => s.user_id))) : [];
    
    // Mapear unidades por usuário para garantir que só mostramos unidades da Farmácia
    const userUnitsMap = {};
    if (scopeData) {
        scopeData.forEach(s => {
            const uName = s.units?.name;
            if (uName) {
                if (!userUnitsMap[s.user_id]) userUnitsMap[s.user_id] = new Set();
                userUnitsMap[s.user_id].add(uName);
            }
        });
    }

    // 3. Chamar a RPC para obter dados de Auth + Tenants
    const { data, error } = await supabase.rpc('get_farmacia_users_with_auth', {
        p_tenant_id: tenantId
    });

    if (error) {
        console.error('Erro ao buscar usuários:', error);
        throw error;
    }

    if (!data) return [];

    // 3.5. Coletar unidades extras da própria RPC (útil para VISUALIZADOR que sofre bloqueio RLS na tabela de scopes)
    data.forEach(row => {
        const userId = row.user_id || row.id;
        if (!useActiveScopesOnly && row.unit_code) {
            if (!userUnitsMap[userId]) userUnitsMap[userId] = new Set();
            userUnitsMap[userId].add(row.unit_code);
        }
    });

    const groupedUsers = {};

    data.forEach(row => {
        const userId = row.user_id || row.id;
        
        let hasAccess = farmaciaUserIds.includes(userId);
        
        // Burlar bloqueio de RLS para VISUALIZADOR usando as unidades permitidas pelo contexto
        if (!hasAccess && allowedUnitNames) {
            const uUnits = userUnitsMap[userId] ? Array.from(userUnitsMap[userId]) : [];
            if (allowedUnitNames.includes('TODAS') || uUnits.some(u => allowedUnitNames.includes(u))) {
                hasAccess = true;
            }
        }

        // 4. FILTRAR: Só incluir se o usuário tiver acesso à Farmácia
        if (!hasAccess) return;

        const key = row.user_tenant_id || userId;

        if (!groupedUsers[key]) {
            groupedUsers[key] = {
                id: userId, 
                user_tenant_id: row.user_tenant_id || key,
                name: row.full_name || row.name || 'Usuário Sem Nome',
                email: row.email || '',
                profile: row.role || row.profile || 'OPERADOR',
                status: (row.is_active === true || row.status === 'ATIVO') ? 'ATIVO' : 'INATIVO',
                secretariat_name: row.secretariat_name || '',
                units: userUnitsMap[userId] ? Array.from(userUnitsMap[userId]) : []
            };
        }
    });

    return Object.values(groupedUsers);
};

/**
 * Cria um usuário via Edge Function com provisionamento completo.
 */
export const createFarmaciaUser = async (tenantId, userData) => {
    const result = await manageUserRequest('POST', {
        email: userData.email, name: userData.name,
        role: userData.profile, is_active: userData.status === 'ATIVO',
        tenant_id: tenantId, module_key: 'FARMACIA', ...await resolveFarmaciaUnits(tenantId, userData.units)
    });
    return { success: true, user_id: result.user_id };
};

/**
 * Atualiza um usuário via Edge Function com provisionamento completo.
 */
export const updateFarmaciaUser = async (userTenantId, userData) => {
    const link = await resolveUserLink(userTenantId);
    return manageUserRequest('PUT', {
        user_id: link.user_id, tenant_id: link.tenant_id, module_key: 'FARMACIA',
        email: userData.email, name: userData.name, role: userData.profile,
        is_active: userData.status === undefined ? undefined : userData.status === 'ATIVO',
        ...await resolveFarmaciaUnits(link.tenant_id, userData.units)
    });
};

/**
 * Atualiza exclusivamente as unidades autorizadas de um operador.
 * A autorização e a atualização atômica são verificadas pela RPC.
 */
export const updateFarmaciaUserUnits = async (tenantId, userId, units) => {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidPattern.test(tenantId || '') || !uuidPattern.test(userId || '')) {
        throw new Error('Município ou usuário inválido.');
    }
    if (!Array.isArray(units) || units.length < 1 || units.length > 2 ||
        new Set(units).size !== units.length || units.some(unit => !['UPA', 'UMSJ'].includes(unit))) {
        throw new Error('Selecione UPA, UMSJ ou ambas.');
    }
    const { data, error } = await supabase.rpc('update_farmacia_user_units', {
        p_tenant_id: tenantId,
        p_user_id: userId,
        p_unit_names: units
    });
    if (error) throw error;
    if (data?.success !== true || data.user_id !== userId || !Array.isArray(data.units) ||
        data.units.length !== units.length || !units.every(unit => data.units.includes(unit))) {
        throw new Error('Não foi possível confirmar a atualização das unidades. Recarregue a lista antes de tentar novamente.');
    }
    return data;
};

/**
 * Alterna apenas a situação (Toggle) do acesso ao tenant.
 */
export const toggleFarmaciaUserStatus = async (userTenantId, isActive) => {
    const link = await resolveUserLink(userTenantId);
    await manageUserRequest('PATCH', { action: 'set_user_status', user_id: link.user_id,
        tenant_id: link.tenant_id, module_key: 'FARMACIA', is_active: isActive });
    return true;
};

/**
 * Delete 
 */
 
export const deleteFarmaciaUser = async (user) => {
    const link = await resolveUserLink(user.user_id || user.auth_user_id || user.id || user.user_tenant_id);
    await manageUserRequest('DELETE', { user_id: link.user_id, tenant_id: link.tenant_id, module_key: 'FARMACIA' });
    return true;
};