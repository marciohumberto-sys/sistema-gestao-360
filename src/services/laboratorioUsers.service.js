import { supabase } from '../lib/supabase';
import { manageUserRequest, resolveUserLink } from './manageUserRequest';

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
 * Busca a lista consolidade de usuários vinculados ao módulo LABORATORIO.
 */
export const fetchLaboratorioUsers = async (tenantId) => {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData?.session?.access_token) {
        throw new Error('Sua sessão expirou. Entre novamente.');
    }

    const payload = {
        tenant_id: tenantId,
        module_key: 'LABORATORIO'
    };

    const response = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/list-laboratorio-users`,
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${sessionData.session.access_token}`
            },
            body: JSON.stringify(payload)
        }
    );

    const result = await response.json();

    if (!response.ok) {
        if (response.status === 401) {
            throw new Error('Sua sessão expirou. Entre novamente.');
        }
        if (response.status === 403) {
            throw new Error('Você não possui permissão para visualizar os usuários do Laboratório.');
        }
        console.error('Erro na Edge Function list-laboratorio-users:', result.error || response.statusText);
        throw new Error('Não foi possível carregar os usuários do Laboratório.');
    }

    return result.users || [];
};

export const createLaboratorioUser = async (tenantId, userData) => {
    // Laboratório: usar o escopo institucional autorizado, nunca a primeira secretaria do tenant.
    const { data: session, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !session?.session?.user?.id) throw new Error('Sua sessão expirou.');
    const { data: moduleRow, error: moduleError } = await supabase.from('system_modules').select('id').eq('key', 'LABORATORIO').single();
    if (moduleError || !moduleRow) throw new Error('Módulo Laboratório não encontrado.');
    const { data: labScopes, error: scopeError } = await supabase.from('user_access_scopes').select('secretariat_id, unit_id').eq('tenant_id', tenantId).eq('module_id', moduleRow.id).eq('is_active', true);
    if (scopeError) throw new Error('Falha ao localizar a secretaria do Laboratório.');
    const secretariats = [...new Set((labScopes || []).map(s => s.secretariat_id).filter(Boolean))];
    if (secretariats.length !== 1) throw new Error('Secretaria do Laboratório não identificada de forma única.');
    const secretariatId = secretariats[0];
    const unitId = null;

    // 1. Tentar localizar o usuário existente pelo e-mail (reaproveitar e apenas vincular)
    const { data: existingUsers, error: existingError } = await supabase.rpc('get_farmacia_users_with_auth', {
        p_tenant_id: tenantId
    });
    
    if (existingError) throw new Error('Falha ao verificar usuário existente.');
    const existingUser = existingUsers?.find(u => (u.email || '').toLowerCase() === (userData.email || '').toLowerCase());
    
    if (existingUser) {
        console.log('[Laboratorio] Usuário já existe. Realizando vínculo/update via PUT...');
        const payload = {
            user_id: existingUser.user_id || existingUser.id,
            email: userData.email,
            name: userData.name,
            role: userData.profile,
            is_active: userData.status === 'ATIVO',
            tenant_id: tenantId,
            module_key: 'LABORATORIO',
            activate_module: userData.status === 'ATIVO',
            unit_id: unitId,
            secretariat_id: secretariatId
        };

        await manageUserRequest('PUT', payload);

        return { success: true, user_id: payload.user_id };
    }

    // 2. Se não existe, prosseguir com a criação via POST
    const payload = {
        email: userData.email,
        name: userData.name,
        role: userData.profile,
        is_active: userData.status === 'ATIVO',
        tenant_id: tenantId,
        module_key: 'LABORATORIO',
        unit_id: unitId,
        secretariat_id: secretariatId
    };

    const { data: sessionData, error: createSessionError } = await supabase.auth.getSession();
    if (createSessionError || !sessionData?.session?.access_token) {
        throw new Error('Sua sessão expirou. Entre novamente para cadastrar o usuário.');
    }

    const response = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-laboratorio-user`,
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${sessionData.session.access_token}`
            },
            body: JSON.stringify(payload)
        }
    );

    const result = await response.json();
    
    if (!response.ok) {
        if (response.status === 401) {
            throw new Error('Sua sessão expirou. Entre novamente para cadastrar o usuário.');
        }
        if (response.status === 403) {
            throw new Error('Você não possui permissão para cadastrar usuários do Laboratório.');
        }
        if (response.status === 409 || result.error === 'USER_ALREADY_EXISTS') {
            throw new Error('Este e-mail já pertence a outro usuário do sistema. Verifique se ele deve ser vinculado ao Laboratório.');
        }
        throw new Error('Não foi possível criar o usuário do Laboratório.');
    }

    return { success: true, user_id: result.user_id };
};

export const updateLaboratorioUser = async (userTenantId, userData) => {
    const link = await resolveUserLink(userTenantId);
    // A tela não edita secretaria/unidade; preservar o escopo atual.
    return manageUserRequest('PUT', {
        user_id: link.user_id, tenant_id: link.tenant_id, module_key: 'LABORATORIO',
        email: userData.email, name: userData.name, role: userData.profile,
        is_active: userData.status === undefined ? undefined : userData.status === 'ATIVO'
    });
};

export const toggleLaboratorioUserStatus = async (userTenantId, isActive) => {
    const link = await resolveUserLink(userTenantId);
    await manageUserRequest('PATCH', { action: 'set_user_status', user_id: link.user_id,
        tenant_id: link.tenant_id, module_key: 'LABORATORIO', is_active: isActive });
    return true;
};

export const deleteLaboratorioUser = async (user) => {
    const link = await resolveUserLink(user.user_id || user.auth_user_id || user.id || user.user_tenant_id);
    await manageUserRequest('DELETE', { user_id: link.user_id, tenant_id: link.tenant_id, module_key: 'LABORATORIO' });
    return true;
};

// =========================================================
// FUNÇÕES PARA DADOS PROFISSIONAIS (CRBM E ASSINATURA)
// =========================================================

export const getLaboratorioProfessionalData = async (tenantId, userId) => {
    const { data, error } = await supabase
        .from('user_tenants')
        .select('crbm, signature_path')
        .eq('tenant_id', tenantId)
        .eq('user_id', userId)
        .single();
        
    if (error && error.code !== 'PGRST116') {
        throw error;
    }
    
    return data || { crbm: null, signature_path: null };
};

export const getLaboratorioSignatureSignedUrl = async (signaturePath) => {
    if (!signaturePath) return null;
    
    const { data, error } = await supabase.storage
        .from('laboratorio-assinaturas')
        .createSignedUrl(signaturePath, 300); // 5 minutos
        
    if (error) {
        throw new Error(`Erro ao gerar prévia da assinatura: ${error.message}`);
    }
    
    return data?.signedUrl;
};

export const uploadLaboratorioSignature = async (tenantId, userId, file) => {
    if (!file) return null;
    
    // Extrai extensão do arquivo original
    const ext = file.name.split('.').pop().toLowerCase();
    
    // Formato: tenant_id/user_id/assinatura-timestamp.extensao
    const filePath = `${tenantId}/${userId}/assinatura-${Date.now()}.${ext}`;
    
    const { data, error } = await supabase.storage
        .from('laboratorio-assinaturas')
        .upload(filePath, file, {
            cacheControl: '3600',
            upsert: false,
            contentType: file.type
        });
        
    if (error) {
        throw new Error(`Erro no upload da assinatura: ${error.message}`);
    }
    
    return data.path;
};

export const updateLaboratorioProfessionalData = async (tenantId, userId, crbm, signaturePath) => {
    if (crbm === undefined && signaturePath === undefined) return true;
    await manageUserRequest('PATCH', {
        action: 'update_lab_professional_data', tenant_id: tenantId, user_id: userId,
        crbm, signature_path: signaturePath
    });
    return true;
};

