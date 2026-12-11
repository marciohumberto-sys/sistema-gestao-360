import { supabase } from '../lib/supabase';

// Somente sessão autenticada; nunca usar a chave anon como identidade.
export async function manageUserRequest(method, payload) {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data?.session?.access_token) throw new Error('Sua sessão expirou. Entre novamente.');
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/manage-user-v2`, {
        method,
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${data.session.access_token}`, 'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY },
        body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success !== true) throw new Error(result.error || `Falha no gerenciamento de usuários (${response.status}).`);
    return result;
}

export async function resolveUserLink(identifier) {
    if (typeof identifier !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identifier)) throw new Error('Identificador de usuário inválido.');
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData?.session?.user?.id) throw new Error('Sua sessão expirou.');
    const { data: own, error: ownError } = await supabase.from('user_tenants').select('tenant_id').eq('user_id', sessionData.session.user.id).eq('is_active', true).single();
    if (ownError || !own) throw new Error('Tenant ativo não encontrado.');
    const { data, error } = await supabase.from('user_tenants').select('id, user_id, tenant_id').eq('tenant_id', own.tenant_id).or(`id.eq.${identifier},user_id.eq.${identifier}`).maybeSingle();
    if (error || !data) throw new Error('Usuário não encontrado no tenant atual.');
    return data;
}

export function generateInitialPassword() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return 'Aa9!' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export async function resolveFarmaciaUnits(tenantId, names) {
    if (!Array.isArray(names) || !names.length) throw new Error('Selecione uma unidade.');
    const unique = [...new Set(names)];
    const { data: secs, error: secError } = await supabase.from('secretariats').select('id').eq('tenant_id', tenantId);
    if (secError || !secs?.length) throw new Error('Secretarias do tenant não encontradas.');
    const { data, error } = await supabase.from('units').select('id, name, secretariat_id').in('secretariat_id', secs.map(s => s.id)).in('name', unique);
    if (error || !data || unique.some(name => data.filter(u => u.name === name).length !== 1)) throw new Error('Unidade inexistente ou ambígua no tenant.');
    const rows = unique.map(name => data.find(u => u.name === name));
    if (rows.some(u => u.secretariat_id !== rows[0].secretariat_id)) throw new Error('As unidades devem pertencer à mesma secretaria.');
    return { unit_id: rows[0].id, unit_ids: rows.map(u => u.id), secretariat_id: rows[0].secretariat_id };
}
