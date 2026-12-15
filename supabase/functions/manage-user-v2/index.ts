import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient, type User } from "jsr:@supabase/supabase-js@2";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, PUT, PATCH, DELETE, OPTIONS",
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SIGNATURE_FILENAME_REGEX = /^assinatura-[0-9]+\.(png|jpg|jpeg)$/i;

type ModuleKey = "FARMACIA" | "COMPRAS" | "PLANEJAMENTO_ESTRATEGICO" | "LABORATORIO";
type PatchAction = "set_user_status" | "update_lab_professional_data" | "change_own_farmacia_unit";

const VALID_MODULES: ReadonlySet<ModuleKey> = new Set([
  "FARMACIA",
  "COMPRAS",
  "PLANEJAMENTO_ESTRATEGICO",
  "LABORATORIO",
]);

const ASSIGNABLE_ROLES_BY_MODULE: Record<ModuleKey, ReadonlySet<string>> = {
  FARMACIA: new Set(["ADMIN", "GESTOR", "OPERADOR", "VISUALIZADOR"]),
  COMPRAS: new Set(["ADMIN", "GESTOR", "OPERADOR", "VISUALIZADOR"]),
  PLANEJAMENTO_ESTRATEGICO: new Set(["ADMIN", "GESTOR", "OPERADOR", "VISUALIZADOR"]),
  LABORATORIO: new Set(["ADMINISTRADOR", "BIOMEDICO", "TECNICO", "COLETA", "RECEPCAO", "VISUALIZADOR"]),
};

const MODULE_COMPATIBLE_ROLES: Record<ModuleKey, ReadonlySet<string>> = {
  FARMACIA: new Set(["SUPERADMIN", "ADMIN", "GESTOR", "OPERADOR", "VISUALIZADOR"]),
  COMPRAS: new Set(["SUPERADMIN", "ADMIN", "GESTOR", "OPERADOR", "VISUALIZADOR"]),
  PLANEJAMENTO_ESTRATEGICO: new Set(["SUPERADMIN", "ADMIN", "GESTOR", "OPERADOR", "VISUALIZADOR"]),
  LABORATORIO: new Set([
    "SUPERADMIN",
    "ADMIN",
    "GESTOR",
    "OPERADOR",
    "ADMINISTRADOR",
    "RECEPCAO",
    "COLETA",
    "TECNICO",
    "BIOMEDICO",
    "VISUALIZADOR",
  ]),
};

const PLANEJAMENTO_ADMIN_SECRETARIATS: ReadonlySet<string> = new Set([
  "planejamento e inovação",
  "planejamento e inovacao",
  "gabinete",
]);

const POST_ALLOWED_KEYS = new Set([
  "email",
  // Campos legados aceitos por compatibilidade; o servidor ignora seus valores.
  "password",
  "tempPassword",
  "name",
  "full_name",
  "role",
  "is_active",
  "tenant_id",
  "tenant_slug",
  "module_id",
  "module_key",
  "secretariat_id",
  "secretariat_name",
  "unit_id",
  "unit_ids",
  "is_primary_secretariat",
]);

const PUT_ALLOWED_KEYS = new Set([
  "user_id",
  "email",
  "name",
  "full_name",
  "role",
  "is_active",
  "tenant_id",
  "tenant_slug",
  "module_id",
  "module_key",
  "secretariat_id",
  "secretariat_name",
  "unit_id",
  "unit_ids",
  "is_primary_secretariat",
  "activate_module",
]);

const DELETE_ALLOWED_KEYS = new Set(["user_id", "email", "tenant_id", "tenant_slug", "module_id", "module_key"]);
const PATCH_STATUS_ALLOWED_KEYS = new Set(["action", "user_id", "is_active", "tenant_id", "tenant_slug", "module_id", "module_key"]);
const PATCH_LAB_PROF_ALLOWED_KEYS = new Set(["action", "user_id", "tenant_id", "tenant_slug", "crbm", "signature_path"]);
const PATCH_FARMACIA_UNIT_ALLOWED_KEYS = new Set(["action", "unit_id", "unit_name", "tenant_id", "tenant_slug"]);

interface TenantRow {
  id: string;
  slug: string | null;
}

interface ModuleRow {
  id: string;
  key: ModuleKey;
  is_active: boolean;
}

interface SecretariatRow {
  id: string;
  tenant_id: string;
  name: string;
}

interface UnitRow {
  id: string;
  name: string;
  secretariat_id: string;
}

interface UserTenantRow {
  id: string;
  tenant_id: string;
  user_id: string;
  role: string;
  is_active: boolean;
  crbm?: string | null;
  signature_path?: string | null;
}

interface UserScopeRow {
  id: string;
  tenant_id: string;
  user_id: string;
  module_id: string;
  secretariat_id: string | null;
  unit_id: string | null;
  is_active: boolean;
  is_primary_secretariat: boolean | null;
}

interface RequesterAdminAuth {
  requesterId: string;
  requesterRole: string;
  isSuperAdmin: boolean;
  hasUnrestrictedModuleScope: boolean;
  authorizedUnitIds: Set<string>;
  authorizedSecretariatIds: Set<string>;
  requesterScopes?: UserScopeRow[];
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

class ScopeSyncStepError extends Error {
  step: string;
  pgCode: string;
  constructor(step: string, pgError?: unknown) {
    const pgCode = extractSafePgCode(pgError);
    super(`${step}:${pgCode}`);
    this.name = "ScopeSyncStepError";
    this.step = step;
    this.pgCode = pgCode;
  }
}

function extractSafePgCode(err: unknown): string {
  if (isPlainObject(err) && typeof err.code === "string" && err.code.trim()) {
    return err.code.trim();
  }
  return "UNKNOWN";
}

function logSafeStepFailure(
  context: string,
  step: string,
  err?: unknown,
  meta?: Record<string, string | number | boolean | null>,
): void {
  console.error(
    JSON.stringify({
      tag: "[manage-user]",
      context,
      step,
      pg_code: extractSafePgCode(err),
      ...(meta ?? {}),
    }),
  );
}

function jsonResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(status: number, message: string): Response {
  return jsonResponse({ success: false, error: message }, status);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function assertAllowedKeys(body: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, `Campo não permitido na requisição: ${key}`);
    }
  }
}

function normalizeRole(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "Perfil de acesso inválido.");
  }
  return value.trim().toUpperCase();
}

function normalizeEmailValue(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "E-mail inválido.");
  }
  const normalized = value.trim().toLowerCase();
  if (normalized.length > 254 || !EMAIL_REGEX.test(normalized)) {
    throw new HttpError(400, "Formato de e-mail inválido.");
  }
  return normalized;
}

function resolveValidatedName(body: Record<string, unknown>, required: boolean): string | undefined {
  const hasName = body.name !== undefined;
  const hasFullName = body.full_name !== undefined;

  if (!hasName && !hasFullName) {
    if (required) throw new HttpError(400, "Nome completo é obrigatório.");
    return undefined;
  }
  if (hasName && (typeof body.name !== "string" || !body.name.trim())) {
    throw new HttpError(400, "Nome inválido.");
  }
  if (hasFullName && (typeof body.full_name !== "string" || !body.full_name.trim())) {
    throw new HttpError(400, "Nome completo inválido.");
  }

  const trimmedName = hasName ? (body.name as string).trim() : undefined;
  const trimmedFullName = hasFullName ? (body.full_name as string).trim() : undefined;

  if (trimmedName !== undefined && trimmedFullName !== undefined && trimmedName !== trimmedFullName) {
    throw new HttpError(400, "Inconsistência entre name e full_name.");
  }

  const finalName = (trimmedName ?? trimmedFullName)!;
  if (finalName.length < 2 || finalName.length > 150) {
    throw new HttpError(400, "O nome deve possuir entre 2 e 150 caracteres.");
  }
  return finalName;
}

function resolveInitialPassword(envSharedTempPassword?: string): string {
  if (!envSharedTempPassword || envSharedTempPassword.length < 8 || envSharedTempPassword.length > 128 ||
      !/[A-Z]/.test(envSharedTempPassword) || !/[a-z]/.test(envSharedTempPassword) ||
      !/[0-9]/.test(envSharedTempPassword) || !/[^A-Za-z0-9]/.test(envSharedTempPassword)) {
    throw new HttpError(500, "Senha temporária não configurada adequadamente no servidor.");
  }
  return envSharedTempPassword;
}

function decodeJwtClaimsUnverified(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const parsed = JSON.parse(atob(padded));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function authenticateRequester(
  req: Request,
  anonClient: SupabaseClient,
  supabaseAnonKey: string,
  serviceRoleKey: string,
): Promise<User> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new HttpError(401, "Não autenticado.");
  }

  const token = authHeader.slice(7).trim();
  if (!token || token.length < 20) {
    throw new HttpError(401, "Token de autenticação ausente ou inválido.");
  }
  if (token === supabaseAnonKey || token === serviceRoleKey) {
    throw new HttpError(401, "Chave de API não pode ser utilizada como identidade do solicitante.");
  }

  const claims = decodeJwtClaimsUnverified(token);
  if (!claims) {
    throw new HttpError(401, "Formato de token inválido.");
  }

  const tokenRole = typeof claims.role === "string" ? claims.role.trim().toLowerCase() : "";
  if (tokenRole === "anon" || tokenRole === "service_role" || !claims.sub) {
    throw new HttpError(401, "Sessão de usuário inválida para esta operação.");
  }

  const { data, error } = await anonClient.auth.getUser(token);
  if (error || !data?.user?.id) {
    throw new HttpError(401, "Sessão expirada ou inválida.");
  }
  return data.user;
}

async function resolveAndValidateTenant(
  adminClient: SupabaseClient,
  body: Record<string, unknown>,
): Promise<TenantRow> {
  const hasId = body.tenant_id !== undefined && body.tenant_id !== null && body.tenant_id !== "";
  const hasSlug = body.tenant_slug !== undefined && body.tenant_slug !== null && body.tenant_slug !== "";

  if (!hasId && !hasSlug) {
    throw new HttpError(400, "Identificador do tenant (tenant_id ou tenant_slug) é obrigatório.");
  }

  let tenantById: TenantRow | null = null;
  let tenantBySlug: TenantRow | null = null;

  if (hasId) {
    if (!isValidUuid(body.tenant_id)) throw new HttpError(400, "tenant_id inválido.");
    const { data, error } = await adminClient
      .from("tenants")
      .select("id, slug")
      .eq("id", body.tenant_id.trim())
      .maybeSingle();
    if (error) {
      console.error("[manage-user] tenant id lookup error:", error.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar tenant.");
    }
    if (!data) throw new HttpError(400, "Tenant informado não existe.");
    tenantById = data as TenantRow;
  }

  if (hasSlug) {
    if (typeof body.tenant_slug !== "string" || !body.tenant_slug.trim()) {
      throw new HttpError(400, "tenant_slug inválido.");
    }
    const { data, error } = await adminClient
      .from("tenants")
      .select("id, slug")
      .eq("slug", body.tenant_slug.trim())
      .maybeSingle();
    if (error) {
      console.error("[manage-user] tenant slug lookup error:", error.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar tenant.");
    }
    if (!data) throw new HttpError(400, "Tenant informado pelo slug não existe.");
    tenantBySlug = data as TenantRow;
  }

  if (tenantById && tenantBySlug && tenantById.id !== tenantBySlug.id) {
    throw new HttpError(400, "Inconsistência entre tenant_id e tenant_slug.");
  }
  return (tenantById ?? tenantBySlug)!;
}

async function resolveAndValidateModule(
  adminClient: SupabaseClient,
  body: Record<string, unknown>,
): Promise<ModuleRow> {
  const hasId = body.module_id !== undefined && body.module_id !== null && body.module_id !== "";
  const hasKey = body.module_key !== undefined && body.module_key !== null && body.module_key !== "";

  if (!hasId && !hasKey) {
    throw new HttpError(400, "Identificador do módulo (module_id ou module_key) é obrigatório.");
  }

  let modById: ModuleRow | null = null;
  let modByKey: ModuleRow | null = null;

  if (hasId) {
    if (!isValidUuid(body.module_id)) throw new HttpError(400, "module_id inválido.");
    const { data, error } = await adminClient
      .from("system_modules")
      .select("id, key, is_active")
      .eq("id", body.module_id.trim())
      .maybeSingle();
    if (error) {
      console.error("[manage-user] module id lookup error:", error.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar módulo.");
    }
    if (!data) throw new HttpError(400, "Módulo informado não existe.");
    const keyUpper = String(data.key ?? "").trim().toUpperCase() as ModuleKey;
    if (!VALID_MODULES.has(keyUpper)) {
      throw new HttpError(400, "Módulo não suportado pelo gerenciamento de usuários.");
    }
    modById = { id: data.id, key: keyUpper, is_active: Boolean(data.is_active) };
  }

  if (hasKey) {
    if (typeof body.module_key !== "string" || !body.module_key.trim()) {
      throw new HttpError(400, "module_key inválido.");
    }
    const normalizedKey = body.module_key.trim().toUpperCase() as ModuleKey;
    if (!VALID_MODULES.has(normalizedKey)) throw new HttpError(400, "module_key inválido.");

    const { data, error } = await adminClient
      .from("system_modules")
      .select("id, key, is_active")
      .eq("key", normalizedKey)
      .maybeSingle();
    if (error) {
      console.error("[manage-user] module key lookup error:", error.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar módulo.");
    }
    if (!data) throw new HttpError(400, "Módulo informado não existe.");
    modByKey = { id: data.id, key: normalizedKey, is_active: Boolean(data.is_active) };
  }

  if (modById && modByKey && modById.id !== modByKey.id) {
    throw new HttpError(400, "Inconsistência entre module_id e module_key.");
  }

  const resolved = (modById ?? modByKey)!;
  if (!resolved.is_active) {
    throw new HttpError(400, "O módulo informado encontra-se inativo.");
  }
  return resolved;
}

async function resolveAndValidateSecretariatAndUnits(
  adminClient: SupabaseClient,
  tenantId: string,
  moduleKey: ModuleKey,
  body: Record<string, unknown>,
  options: { allowOmitScopeFields?: boolean } = {},
): Promise<{
  secretariat: SecretariatRow | null;
  unit: UnitRow | null;
  explicitUnitIds: string[] | null;
  unitProvided: boolean;
}> {
  const rawSecId = body.secretariat_id;
  const rawSecName = body.secretariat_name;
  const hasSecId = rawSecId !== undefined && rawSecId !== null && rawSecId !== "";
  const hasSecName = rawSecName !== undefined && rawSecName !== null && rawSecName !== "";

  const unitProvided = body.unit_id !== undefined || body.unit_ids !== undefined;
  const hasUnitId = body.unit_id !== undefined && body.unit_id !== null && body.unit_id !== "";
  const hasUnitIds = body.unit_ids !== undefined;

  let resolvedUnit: UnitRow | null = null;
  let explicitUnitIds: string[] | null = null;

  if (hasUnitIds) {
    if (moduleKey !== "FARMACIA") {
      throw new HttpError(400, "Lista unit_ids é suportada apenas no módulo FARMACIA.");
    }
    if (!Array.isArray(body.unit_ids) || body.unit_ids.length === 0) {
      throw new HttpError(400, "unit_ids deve ser uma lista não vazia de UUIDs.");
    }
    const deduped: string[] = [];
    for (const u of body.unit_ids) {
      if (!isValidUuid(u)) throw new HttpError(400, "UUID inválido em unit_ids.");
      const trimmed = u.trim();
      if (!deduped.includes(trimmed)) deduped.push(trimmed);
    }
    explicitUnitIds = deduped;
  }

  if (body.unit_id !== undefined && body.unit_id !== null && body.unit_id !== "" && !isValidUuid(body.unit_id)) {
    throw new HttpError(400, "unit_id inválido.");
  }
  if (hasUnitId && explicitUnitIds && !explicitUnitIds.includes((body.unit_id as string).trim())) {
    throw new HttpError(400, "Inconsistência entre unit_id e unit_ids.");
  }

  if (hasUnitId) {
    const { data: uRow, error: uErr } = await adminClient
      .from("units")
      .select("id, name, secretariat_id")
      .eq("id", (body.unit_id as string).trim())
      .maybeSingle();
    if (uErr) {
      console.error("[manage-user] unit lookup error:", uErr.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar unidade.");
    }
    if (!uRow) throw new HttpError(400, "Unidade operacional informada não existe.");
    resolvedUnit = uRow as UnitRow;
  }

  let secById: SecretariatRow | null = null;
  let secByName: SecretariatRow | null = null;

  if (hasSecId) {
    if (!isValidUuid(rawSecId)) throw new HttpError(400, "secretariat_id inválido.");
    const { data: sRow, error: sErr } = await adminClient
      .from("secretariats")
      .select("id, tenant_id, name")
      .eq("id", rawSecId.trim())
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (sErr) {
      console.error("[manage-user] secretariat id lookup error:", sErr.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar secretaria.");
    }
    if (!sRow) throw new HttpError(400, "Secretaria inválida ou não pertencente ao tenant informado.");
    secById = sRow as SecretariatRow;
  }

  if (hasSecName) {
    if (typeof rawSecName !== "string" || !rawSecName.trim()) {
      throw new HttpError(400, "secretariat_name inválido.");
    }
    const targetNameLower = rawSecName.trim().toLowerCase();
    const { data: sRows, error: sErr } = await adminClient
      .from("secretariats")
      .select("id, tenant_id, name")
      .eq("tenant_id", tenantId);
    if (sErr) {
      console.error("[manage-user] secretariat list error:", sErr.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar secretaria.");
    }
    const matches = (sRows ?? []).filter((s) => String(s.name ?? "").trim().toLowerCase() === targetNameLower);
    if (matches.length === 0) throw new HttpError(400, "Secretaria informada pelo nome não foi encontrada no tenant.");
    if (matches.length > 1) throw new HttpError(400, "Nome de secretaria ambíguo no tenant; informe secretariat_id.");
    secByName = matches[0] as SecretariatRow;
  }

  if (secById && secByName && secById.id !== secByName.id) {
    throw new HttpError(400, "Inconsistência entre secretariat_id e secretariat_name.");
  }

  let resolvedSecretariat: SecretariatRow | null = secById ?? secByName;

  if (!resolvedSecretariat && resolvedUnit) {
    const { data: unitSec, error: unitSecErr } = await adminClient
      .from("secretariats")
      .select("id, tenant_id, name")
      .eq("id", resolvedUnit.secretariat_id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (unitSecErr) {
      console.error("[manage-user] unit secretariat error:", unitSecErr.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar secretaria da unidade.");
    }
    if (!unitSec) throw new HttpError(400, "A unidade informada não pertence a uma secretaria deste tenant.");
    resolvedSecretariat = unitSec as SecretariatRow;
  }

  if (resolvedUnit && (!resolvedSecretariat || resolvedUnit.secretariat_id !== resolvedSecretariat.id)) {
    throw new HttpError(400, "A unidade informada não pertence à secretaria e ao tenant informados.");
  }

  if (explicitUnitIds) {
    const { data: uRows, error: uListErr } = await adminClient
      .from("units")
      .select("id, name, secretariat_id")
      .in("id", explicitUnitIds);
    if (uListErr) {
      console.error("[manage-user] unit_ids lookup error:", uListErr.code ?? "UNKNOWN");
      throw new HttpError(500, "Erro interno ao validar unidades.");
    }
    if (!uRows || uRows.length !== explicitUnitIds.length) {
      throw new HttpError(400, "Uma ou mais unidades em unit_ids não existem.");
    }
    if (!resolvedSecretariat) {
      const { data: unitSec, error: unitSecErr } = await adminClient
        .from("secretariats")
        .select("id, tenant_id, name")
        .eq("id", uRows[0].secretariat_id)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (unitSecErr || !unitSec) {
        throw new HttpError(400, "Secretaria das unidades informadas inválida para este tenant.");
      }
      resolvedSecretariat = unitSec as SecretariatRow;
    }
    for (const u of uRows) {
      if (u.secretariat_id !== resolvedSecretariat.id) {
        throw new HttpError(400, "Todas as unidades devem pertencer à secretaria e ao tenant informados.");
      }
    }
    if (!resolvedUnit) resolvedUnit = uRows[0] as UnitRow;
  }

  if (!options.allowOmitScopeFields) {
    if (!resolvedSecretariat) {
      throw new HttpError(400, "Secretaria válida é obrigatória para provisionamento do escopo.");
    }
    if (moduleKey === "FARMACIA" && !resolvedUnit && !explicitUnitIds) {
      throw new HttpError(400, "Unidade operacional (unit_id) é obrigatória para o módulo FARMACIA.");
    }
  }

  return { secretariat: resolvedSecretariat, unit: resolvedUnit, explicitUnitIds, unitProvided };
}

async function authorizeModuleAdmin(
  adminClient: SupabaseClient,
  requesterId: string,
  tenantId: string,
  moduleRow: ModuleRow,
): Promise<RequesterAdminAuth> {
  const { data: activeTenantLinks, error: tenantErr } = await adminClient
    .from("user_tenants")
    .select("id, tenant_id, user_id, role, is_active")
    .eq("user_id", requesterId)
    .eq("is_active", true);

  if (tenantErr) {
    console.error("[manage-user] requester user_tenants error:", tenantErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao verificar permissões do solicitante.");
  }
  if (!activeTenantLinks || activeTenantLinks.length === 0) {
    throw new HttpError(403, "Solicitante sem vínculo ativo no sistema.");
  }

  const matchingTenantRows = activeTenantLinks.filter((t) => t.tenant_id === tenantId);
  if (matchingTenantRows.length !== 1) {
    throw new HttpError(403, "Solicitante sem vínculo ativo válido no tenant informado.");
  }

  const requesterTenant = matchingTenantRows[0] as UserTenantRow;
  const requesterRole = String(requesterTenant.role ?? "").trim().toUpperCase();

  if (requesterRole === "SUPERADMIN") {
    return {
      requesterId,
      requesterRole,
      isSuperAdmin: true,
      hasUnrestrictedModuleScope: true,
      authorizedUnitIds: new Set<string>(),
      authorizedSecretariatIds: new Set<string>(),
    };
  }

  if (!["ADMIN", "ADMINISTRADOR", "GESTOR"].includes(requesterRole)) {
    throw new HttpError(403, "Seu perfil não possui permissão para gerenciar usuários.");
  }

  if (moduleRow.key === "LABORATORIO") {
    if (requesterRole !== "ADMINISTRADOR" && requesterRole !== "ADMIN") {
      throw new HttpError(403, "Apenas SUPERADMIN ou ADMINISTRADOR podem gerenciar usuários do Laboratório.");
    }
  } else if (requesterRole !== "ADMIN" && requesterRole !== "GESTOR") {
    throw new HttpError(403, "Seu perfil não possui autorização administrativa neste módulo.");
  }

  const { data: requesterScopes, error: scopeErr } = await adminClient
    .from("user_access_scopes")
    .select("id, tenant_id, user_id, module_id, secretariat_id, unit_id, is_active, is_primary_secretariat")
    .eq("user_id", requesterId)
    .eq("tenant_id", tenantId)
    .eq("module_id", moduleRow.id)
    .eq("is_active", true);

  if (scopeErr) {
    console.error("[manage-user] requester scopes error:", scopeErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao verificar escopos do solicitante.");
  }
  if (!requesterScopes || requesterScopes.length === 0) {
    throw new HttpError(403, "Solicitante sem escopo ativo no módulo correspondente.");
  }

  const scopesTyped = requesterScopes as UserScopeRow[];
  const authorizedUnitIds = new Set<string>(scopesTyped.map((s) => s.unit_id).filter((id): id is string => Boolean(id)));
  const authorizedSecretariatIds = new Set<string>(
    scopesTyped.map((s) => s.secretariat_id).filter((id): id is string => Boolean(id)),
  );

  if (moduleRow.key === "PLANEJAMENTO_ESTRATEGICO") {
    const primaryScope = scopesTyped.find((s) => s.is_primary_secretariat === true);
    if (!primaryScope?.secretariat_id) {
      throw new HttpError(403, "Solicitante sem secretaria principal ativa no Planejamento.");
    }
    const { data: secData, error: secErr } = await adminClient
      .from("secretariats")
      .select("id, name")
      .eq("id", primaryScope.secretariat_id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (secErr || !secData) {
      throw new HttpError(403, "Secretaria principal do solicitante inválida.");
    }
    const secNameNorm = String(secData.name ?? "").trim().toLowerCase();
    if (!PLANEJAMENTO_ADMIN_SECRETARIATS.has(secNameNorm)) {
      throw new HttpError(
        403,
        "No Planejamento Estratégico, apenas gestores lotados em Planejamento e Inovação ou Gabinete podem administrar usuários.",
      );
    }
    return {
      requesterId,
      requesterRole,
      isSuperAdmin: false,
      hasUnrestrictedModuleScope: true,
      authorizedUnitIds,
      authorizedSecretariatIds,
      requesterScopes: scopesTyped,
    };
  }

  if (moduleRow.key === "FARMACIA") {
    const hasNullUnitWildcard = scopesTyped.some((s) => s.unit_id === null);
    if (!hasNullUnitWildcard && authorizedUnitIds.size === 0) {
      throw new HttpError(403, "Solicitante sem unidade autorizada na Farmácia.");
    }
    return {
      requesterId,
      requesterRole,
      isSuperAdmin: false,
      hasUnrestrictedModuleScope: hasNullUnitWildcard,
      authorizedUnitIds,
      authorizedSecretariatIds,
      requesterScopes: scopesTyped,
    };
  }

  if (moduleRow.key === "COMPRAS") {
    if (authorizedSecretariatIds.size === 0) {
      throw new HttpError(403, "Solicitante sem secretaria autorizada no Compras.");
    }
    return {
      requesterId,
      requesterRole,
      isSuperAdmin: false,
      hasUnrestrictedModuleScope: false,
      authorizedUnitIds,
      authorizedSecretariatIds,
      requesterScopes: scopesTyped,
    };
  }

  const hasNullUnitLab = scopesTyped.some((s) => s.unit_id === null);
  return {
    requesterId,
    requesterRole,
    isSuperAdmin: false,
    hasUnrestrictedModuleScope: hasNullUnitLab || authorizedUnitIds.size === 0,
    authorizedUnitIds,
    authorizedSecretariatIds,
    requesterScopes: scopesTyped,
  };
}

function assertRoleAssignableByRequester(auth: RequesterAdminAuth, moduleKey: ModuleKey, targetRole: string): void {
  if (targetRole === "SUPERADMIN") {
    throw new HttpError(403, "Criação ou promoção para SUPERADMIN não é permitida por esta operação.");
  }
  if (!ASSIGNABLE_ROLES_BY_MODULE[moduleKey].has(targetRole)) {
    throw new HttpError(400, `Perfil '${targetRole}' não é permitido para o módulo ${moduleKey}.`);
  }
  if (!auth.isSuperAdmin && auth.requesterRole === "GESTOR" && (targetRole === "ADMIN" || targetRole === "ADMINISTRADOR")) {
    throw new HttpError(403, "Perfil GESTOR não possui autorização para conceder perfil ADMIN/ADMINISTRADOR.");
  }
}

function assertTargetRoleManageable(auth: RequesterAdminAuth, targetRole: string | null): void {
  if (auth.isSuperAdmin || targetRole === null) return;
  const role = targetRole.trim().toUpperCase();
  if (role === "SUPERADMIN" ||
      (auth.requesterRole === "GESTOR" && ["ADMIN", "ADMINISTRADOR"].includes(role))) {
    throw new HttpError(403, "O perfil do usuário de destino excede sua autorização administrativa.");
  }
}

function assertScopeAuthorizedForRequester(
  auth: RequesterAdminAuth,
  moduleKey: ModuleKey,
  secretariatId: string | null,
  unitIdsToCheck: string[],
): void {
  if (auth.isSuperAdmin) return;
  // Planejamento mantém a regra institucional de gestão central já existente.
  if (moduleKey === "PLANEJAMENTO_ESTRATEGICO" && auth.hasUnrestrictedModuleScope) return;
  if (!secretariatId) throw new HttpError(403, "Secretaria obrigatória para validar autorização.");
  const sameSecretariat = (auth.requesterScopes ?? []).filter(
    (scope) => scope.is_active && scope.secretariat_id === secretariatId,
  );
  // Unidade nula só representa abrangência dentro da própria secretaria.
  const secretaryWide = sameSecretariat.some((scope) => scope.unit_id === null);
  if (secretaryWide) return;
  if (unitIdsToCheck.length === 0 || !unitIdsToCheck.every(
    (id) => sameSecretariat.some((scope) => scope.unit_id === id),
  )) {
    throw new HttpError(403, "Escopo de secretaria ou unidade fora da autorização do solicitante.");
  }
}

function assertExistingModuleScopesManageable(
  auth: RequesterAdminAuth,
  moduleKey: ModuleKey,
  existingModuleScopes: UserScopeRow[],
): void {
  // Escopos inativos também podem ser modificados ou removidos.
  for (const scope of existingModuleScopes) {
    assertScopeAuthorizedForRequester(auth, moduleKey, scope.secretariat_id,
      scope.unit_id ? [scope.unit_id] : []);
  }
}

async function fetchTargetUserContext(
  adminClient: SupabaseClient,
  targetUserId: string,
): Promise<{ authUser: User; allTenants: UserTenantRow[]; allScopes: UserScopeRow[] }> {
  const { data: userRes, error: userErr } = await adminClient.auth.admin.getUserById(targetUserId);
  if (userErr || !userRes?.user) throw new HttpError(404, "Usuário de destino não encontrado.");

  const { data: tenantsData, error: tenantsErr } = await adminClient
    .from("user_tenants")
    .select("id, tenant_id, user_id, role, is_active, crbm, signature_path")
    .eq("user_id", targetUserId);
  if (tenantsErr) {
    console.error("[manage-user] target user_tenants error:", tenantsErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao consultar vínculos do usuário.");
  }

  const { data: scopesData, error: scopesErr } = await adminClient
    .from("user_access_scopes")
    .select("id, tenant_id, user_id, module_id, secretariat_id, unit_id, is_active, is_primary_secretariat")
    .eq("user_id", targetUserId);
  if (scopesErr) {
    console.error("[manage-user] target scopes error:", scopesErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao consultar escopos do usuário.");
  }

  return {
    authUser: userRes.user,
    allTenants: (tenantsData ?? []) as UserTenantRow[],
    allScopes: (scopesData ?? []) as UserScopeRow[],
  };
}

async function assertNotRemovingLastSuperAdmin(
  adminClient: SupabaseClient,
  tenantId: string,
  targetUserId: string,
): Promise<void> {
  const { data: activeSuperAdmins, error } = await adminClient
    .from("user_tenants")
    .select("user_id")
    .eq("tenant_id", tenantId)
    .eq("role", "SUPERADMIN")
    .eq("is_active", true);
  if (error) {
    console.error("[manage-user] count superadmins error:", error.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao verificar proteção de SUPERADMIN.");
  }
  const remaining = (activeSuperAdmins ?? []).filter((r) => r.user_id !== targetUserId);
  if (remaining.length === 0) {
    throw new HttpError(409, "Operação bloqueada: não é permitido remover ou desativar o último SUPERADMIN ativo.");
  }
}

async function assertRoleCompatibleWithOtherActiveModules(
  adminClient: SupabaseClient,
  otherActiveModuleIds: string[],
  candidateRole: string,
): Promise<void> {
  if (otherActiveModuleIds.length === 0) return;

  const { data: mods, error } = await adminClient.from("system_modules").select("id, key").in("id", otherActiveModuleIds);
  if (error) {
    console.error("[manage-user] check modules compatibility error:", error.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao validar compatibilidade entre módulos.");
  }

  for (const m of mods ?? []) {
    const keyUpper = String(m.key ?? "").trim().toUpperCase() as ModuleKey;
    const compatibleSet = MODULE_COMPATIBLE_ROLES[keyUpper];
    if (compatibleSet && !compatibleSet.has(candidateRole)) {
      throw new HttpError(
        409,
        `O usuário possui acesso ativo ao módulo ${keyUpper}, cujo controle de acesso é incompatível com o perfil '${candidateRole}'.`,
      );
    }
  }
}

async function handlePostCreateUser(
  adminClient: SupabaseClient,
  requester: User,
  body: Record<string, unknown>,
  envSharedTempPassword?: string,
): Promise<Response> {
  assertAllowedKeys(body, POST_ALLOWED_KEYS);

  const email = normalizeEmailValue(body.email);
  const name = resolveValidatedName(body, true)!;
  const password = resolveInitialPassword(envSharedTempPassword);
  const role = normalizeRole(body.role);

  let isActive = true;
  if (body.is_active !== undefined) {
    if (typeof body.is_active !== "boolean") throw new HttpError(400, "Campo is_active deve ser booleano.");
    isActive = body.is_active;
  }
  if (body.is_primary_secretariat !== undefined && body.is_primary_secretariat !== true) {
    throw new HttpError(400, "Na criação do usuário, is_primary_secretariat deve ser true quando informado.");
  }

  const tenant = await resolveAndValidateTenant(adminClient, body);
  const moduleRow = await resolveAndValidateModule(adminClient, body);
  const auth = await authorizeModuleAdmin(adminClient, requester.id, tenant.id, moduleRow);
  assertRoleAssignableByRequester(auth, moduleRow.key, role);

  const scopeResolution = await resolveAndValidateSecretariatAndUnits(
    adminClient,
    tenant.id,
    moduleRow.key,
    body,
    { allowOmitScopeFields: false },
  );

  const targetSecretariat = scopeResolution.secretariat!;
  const unitIdsForInsert: (string | null)[] = scopeResolution.explicitUnitIds
    ? (role === "OPERADOR" || role === "VISUALIZADOR" ? [scopeResolution.explicitUnitIds[0]] : scopeResolution.explicitUnitIds)
    : [scopeResolution.unit?.id ?? null];

  assertScopeAuthorizedForRequester(
    auth,
    moduleRow.key,
    targetSecretariat.id,
    unitIdsForInsert.filter((u): u is string => Boolean(u)),
  );

  const { data: createdAuth, error: createAuthErr } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name, full_name: name },
    app_metadata: { must_change_password: true },
  });

  if (createAuthErr || !createdAuth?.user?.id) {
    const msgLower = (createAuthErr?.message ?? "").toLowerCase();
    if (msgLower.includes("already") || msgLower.includes("registered") || msgLower.includes("exists")) {
      throw new HttpError(409, "Este e-mail já está cadastrado no sistema.");
    }
    console.error("[manage-user] auth createUser error");
    throw new HttpError(500, "Não foi possível criar o usuário na autenticação.");
  }

  const createdUserId = createdAuth.user.id;
  let createdTenantRowId: string | null = null;
  const createdScopeIds: string[] = [];

  try {
    if (createdAuth.user.app_metadata?.must_change_password !== true) {
      const { error: metaErr } = await adminClient.auth.admin.updateUserById(createdUserId, {
        app_metadata: { ...(createdAuth.user.app_metadata ?? {}), must_change_password: true },
      });
      if (metaErr) {
        logSafeStepFailure("POST_CREATE_USER", "AUTH_METADATA_UPDATE", metaErr, { module_key: moduleRow.key });
        throw new Error("AUTH_METADATA_UPDATE_FAILED");
      }
    }

    const { data: insertedTenant, error: insTenantErr } = await adminClient
      .from("user_tenants")
      .insert({ tenant_id: tenant.id, user_id: createdUserId, role, is_active: isActive })
      .select("id")
      .single();
    if (insTenantErr || !insertedTenant?.id) {
      logSafeStepFailure("POST_CREATE_USER", "USER_TENANT_INSERT", insTenantErr, { module_key: moduleRow.key });
      throw new Error("USER_TENANT_INSERT_FAILED");
    }
    createdTenantRowId = insertedTenant.id;

    const dedupedUnitIdsForInsert = Array.from(new Set(unitIdsForInsert));
    const scopePayloads = dedupedUnitIdsForInsert.map((uid, index) => ({
      tenant_id: tenant.id,
      user_id: createdUserId,
      module_id: moduleRow.id,
      secretariat_id: targetSecretariat.id,
      unit_id: uid,
      // Escopo representa vínculo ao módulo; user_tenants.is_active controla bloqueio global.
      is_active: true,
      // Apenas um vínculo principal ativo por user_id, tenant_id e module_id.
      is_primary_secretariat: index === 0,
    }));

    const { data: insertedScopes, error: insScopeErr } = await adminClient
      .from("user_access_scopes")
      .insert(scopePayloads)
      .select("id");
    for (const s of insertedScopes ?? []) {
      if (s?.id) createdScopeIds.push(s.id);
    }
    if (insScopeErr || !insertedScopes || insertedScopes.length !== scopePayloads.length) {
      logSafeStepFailure("POST_CREATE_USER", "USER_SCOPE_INSERT", insScopeErr, { module_key: moduleRow.key });
      throw new Error("USER_SCOPE_INSERT_FAILED");
    }
  } catch {
    let compensationFailed = false;

    if (createdScopeIds.length > 0) {
      const { error: delScopesErr } = await adminClient.from("user_access_scopes").delete().in("id", createdScopeIds);
      if (delScopesErr) {
        compensationFailed = true;
        logSafeStepFailure("POST_ROLLBACK", "ROLLBACK_DELETE_SCOPES", delScopesErr, { module_key: moduleRow.key });
      }
    }
    if (createdTenantRowId) {
      const { error: delTenantErr } = await adminClient.from("user_tenants").delete().eq("id", createdTenantRowId);
      if (delTenantErr) {
        compensationFailed = true;
        logSafeStepFailure("POST_ROLLBACK", "ROLLBACK_DELETE_USER_TENANT", delTenantErr, { module_key: moduleRow.key });
      }
    }
    const { error: delUserErr } = await adminClient.auth.admin.deleteUser(createdUserId);
    if (delUserErr) {
      compensationFailed = true;
      logSafeStepFailure("POST_ROLLBACK", "ROLLBACK_DELETE_AUTH_USER", delUserErr, { module_key: moduleRow.key });
    }

    if (compensationFailed) {
      throw new HttpError(500, "Falha crítica no provisionamento e na compensação automática.");
    }
    throw new HttpError(500, "Não foi possível concluir o provisionamento completo do usuário.");
  }

  return jsonResponse({
    success: true,
    user_id: createdUserId,
    email,
    tenant_id: tenant.id,
    module_id: moduleRow.id,
    secretariat_id: targetSecretariat.id,
  });
}

async function handlePutUpdateUser(
  adminClient: SupabaseClient,
  requester: User,
  body: Record<string, unknown>,
): Promise<Response> {
  assertAllowedKeys(body, PUT_ALLOWED_KEYS);

  if (!isValidUuid(body.user_id)) throw new HttpError(400, "user_id válido é obrigatório.");
  const targetUserId = body.user_id.trim();

  if (body.is_active !== undefined && typeof body.is_active !== "boolean") {
    throw new HttpError(400, "Campo is_active deve ser booleano.");
  }
  if (body.is_primary_secretariat !== undefined && typeof body.is_primary_secretariat !== "boolean") {
    throw new HttpError(400, "Campo is_primary_secretariat deve ser booleano.");
  }

  if (body.activate_module !== undefined && typeof body.activate_module !== "boolean") {
    throw new HttpError(400, "activate_module deve ser booleano.");
  }
  const activateModule = body.activate_module === true;
  const requestedEmail = body.email !== undefined ? normalizeEmailValue(body.email) : undefined;
  const requestedName = resolveValidatedName(body, false);
  const requestedRole = body.role !== undefined ? normalizeRole(body.role) : undefined;

  const tenant = await resolveAndValidateTenant(adminClient, body);
  const moduleRow = await resolveAndValidateModule(adminClient, body);
  const auth = await authorizeModuleAdmin(adminClient, requester.id, tenant.id, moduleRow);

  const targetCtx = await fetchTargetUserContext(adminClient, targetUserId);
  const targetTenantsInCurrent = targetCtx.allTenants.filter((t) => t.tenant_id === tenant.id);
  if (targetTenantsInCurrent.length > 1) {
    throw new HttpError(409, "Usuário possui vínculos duplicados inconsistentes no tenant.");
  }
  const existingTenantRow = targetTenantsInCurrent[0] ?? null;
  if (!existingTenantRow) {
    throw new HttpError(403, "Usuário sem vínculo existente neste tenant. Utilize o cadastro autorizado.");
  }
  assertTargetRoleManageable(auth, existingTenantRow.role);
  if (requester.id === targetUserId) {
    throw new HttpError(403, "Edição administrativa da própria conta não permitida.");
  }

  const targetIsSuperAdminAnywhere = targetCtx.allTenants.some(
    (t) => String(t.role ?? "").trim().toUpperCase() === "SUPERADMIN",
  );
  if (targetIsSuperAdminAnywhere && !auth.isSuperAdmin) {
    throw new HttpError(403, "Apenas SUPERADMIN pode gerenciar contas SUPERADMIN.");
  }

  const existingModuleScopes = targetCtx.allScopes.filter(
    (s) => s.tenant_id === tenant.id && s.module_id === moduleRow.id,
  );
  const activeExistingScopes = existingModuleScopes.filter((s) => s.is_active);
  const otherActiveModuleScopes = targetCtx.allScopes.filter(
    (s) => s.tenant_id === tenant.id && s.module_id !== moduleRow.id && s.is_active === true,
  );
  const otherTenantRows = targetCtx.allTenants.filter((t) => t.tenant_id !== tenant.id);

  assertExistingModuleScopesManageable(auth, moduleRow.key, existingModuleScopes);

  const currentEmail = (targetCtx.authUser.email ?? "").trim().toLowerCase();
  const currentMeta = targetCtx.authUser.user_metadata ?? {};
  const currentName = String(currentMeta.full_name ?? currentMeta.name ?? "").trim();
  const currentRole = existingTenantRow ? String(existingTenantRow.role ?? "").trim().toUpperCase() : null;
  const currentIsActive = existingTenantRow ? Boolean(existingTenantRow.is_active) : null;

  const finalEmail = requestedEmail ?? currentEmail;
  const finalName = requestedName ?? currentName;
  if (!finalEmail || !finalName) throw new HttpError(400, "Usuário sem nome ou e-mail válido para atualização.");

  const finalRole = requestedRole ?? currentRole;
  if (!finalRole) throw new HttpError(400, "Perfil de acesso (role) é obrigatório para novo vínculo no tenant.");

  let finalIsActive: boolean;
  if (body.is_active !== undefined) {
    finalIsActive = body.is_active as boolean;
  } else if (currentIsActive !== null) {
    finalIsActive = currentIsActive;
  } else {
    throw new HttpError(400, "Campo is_active é obrigatório ao criar vínculo inicial no tenant.");
  }

  if (requester.id === targetUserId) {
    if (currentRole !== null && finalRole !== currentRole) {
      throw new HttpError(403, "Não é permitido alterar o próprio perfil administrativo.");
    }
    if (currentIsActive !== null && finalIsActive !== currentIsActive) {
      throw new HttpError(403, "Não é permitido alterar o próprio status de acesso.");
    }
  }

  if (currentRole === "SUPERADMIN") {
    if (!auth.isSuperAdmin) throw new HttpError(403, "Operação restrita a SUPERADMIN.");
    if (finalRole !== "SUPERADMIN" || !finalIsActive) {
      await assertNotRemovingLastSuperAdmin(adminClient, tenant.id, targetUserId);
    }
    if (finalRole !== "SUPERADMIN") assertRoleAssignableByRequester(auth, moduleRow.key, finalRole);
  } else if (
    finalRole !== currentRole ||
    existingModuleScopes.length === 0 ||
    (activateModule && activeExistingScopes.length === 0)
  ) {
    assertRoleAssignableByRequester(auth, moduleRow.key, finalRole);
  }

  if (finalIsActive && otherTenantRows.some((t) => t.is_active === true)) {
    throw new HttpError(
      409,
      "O usuário já possui vínculo ativo em outro tenant. Não é permitido criar segundo vínculo ativo simultâneo.",
    );
  }

  const emailChanged = finalEmail !== currentEmail;
  const nameChanged = finalName !== currentName;
  const roleChanged = currentRole === null || finalRole !== currentRole;
  const statusChanged = currentIsActive === null || finalIsActive !== currentIsActive;

  if ((emailChanged || nameChanged) && otherTenantRows.length > 0) {
    throw new HttpError(403, "Alteração global de identidade multi-tenant indisponível nesta operação.");
  }
  if (!auth.isSuperAdmin) {
    if (otherTenantRows.length > 0) {
      throw new HttpError(403, "Conta vinculada a outro tenant. Alterações exigem autorização global SUPERADMIN.");
    }
    if (targetCtx.allScopes.some((scope) => scope.tenant_id === tenant.id && scope.module_id !== moduleRow.id) && (emailChanged || nameChanged || roleChanged || statusChanged)) {
      throw new HttpError(
        403,
        "Conta compartilhada com outros módulos ativos: administradores setoriais não podem alterar nome, e-mail, perfil ou status global.",
      );
    }
    if (existingModuleScopes.length === 0 && (emailChanged || nameChanged || roleChanged || statusChanged)) {
      throw new HttpError(403, "Vinculação setorial não pode alterar dados globais de uma conta existente.");
    }
    if (existingModuleScopes.length === 0 && moduleRow.key !== "LABORATORIO") {
      throw new HttpError(
        403,
        "Vinculação de conta existente a novo módulo por administração setorial não é permitida neste módulo.",
      );
    }
  }

  const otherActiveModuleIds = Array.from(new Set(otherActiveModuleScopes.map((s) => s.module_id)));
  await assertRoleCompatibleWithOtherActiveModules(adminClient, otherActiveModuleIds, finalRole);

  const scopeResolution = await resolveAndValidateSecretariatAndUnits(
    adminClient,
    tenant.id,
    moduleRow.key,
    body,
    { allowOmitScopeFields: existingModuleScopes.length > 0 },
  );

  const primaryOrFirstExistingScope =
    activeExistingScopes.find((s) => s.is_primary_secretariat === true) ??
    activeExistingScopes[0] ??
    existingModuleScopes.find((s) => s.is_primary_secretariat === true) ??
    existingModuleScopes[0] ??
    null;

  const effectiveSecretariatId =
    scopeResolution.secretariat?.id ?? primaryOrFirstExistingScope?.secretariat_id ?? null;
  if (!effectiveSecretariatId) {
    throw new HttpError(400, "Secretaria válida é obrigatória para configurar o escopo do módulo.");
  }

  const effectiveUnitId = scopeResolution.unitProvided
    ? (scopeResolution.unit?.id ?? null)
    : (primaryOrFirstExistingScope?.unit_id ?? null);

  if (moduleRow.key === "FARMACIA" && !effectiveUnitId && !scopeResolution.explicitUnitIds) {
    throw new HttpError(400, "Unidade operacional válida é obrigatória no módulo FARMACIA.");
  }

  if (effectiveUnitId && !scopeResolution.unitProvided && effectiveSecretariatId !== primaryOrFirstExistingScope?.secretariat_id) {
    throw new HttpError(400, "Informe uma unidade válida ao alterar a secretaria de um escopo com unidade.");
  }
  const unitsToAuthorize = scopeResolution.explicitUnitIds
    ? scopeResolution.explicitUnitIds
    : effectiveUnitId
    ? [effectiveUnitId]
    : [];
  assertScopeAuthorizedForRequester(auth, moduleRow.key, effectiveSecretariatId, unitsToAuthorize);

  let authUpdated = false;
  let createdTenantIdForRollback: string | null = null;
  let tenantUpdatedForRollback = false;
  const insertedScopeIdsForRollback: string[] = [];
  const updatedScopeSnapshotsForRollback: UserScopeRow[] = [];

  try {
    if (emailChanged || nameChanged) {
      const { error: updAuthErr } = await adminClient.auth.admin.updateUserById(targetUserId, {
        email: finalEmail,
        user_metadata: { ...currentMeta, name: finalName, full_name: finalName },
      });
      if (updAuthErr) {
        const msgLower = (updAuthErr.message ?? "").toLowerCase();
        if (msgLower.includes("already") || msgLower.includes("exists") || msgLower.includes("duplicate")) {
          throw new HttpError(409, "O e-mail informado já pertence a outro usuário.");
        }
        logSafeStepFailure("PUT_UPDATE_USER", "AUTH_USER_UPDATE", updAuthErr, { module_key: moduleRow.key });
        throw new Error("AUTH_UPDATE_FAILED");
      }
      authUpdated = true;
    }

    if (existingTenantRow) {
      if (roleChanged || statusChanged) {
        const { error: updTenantErr } = await adminClient
          .from("user_tenants")
          .update({ role: finalRole, is_active: finalIsActive, updated_at: new Date().toISOString() })
          .eq("id", existingTenantRow.id);
        if (updTenantErr) {
          logSafeStepFailure("PUT_UPDATE_USER", "USER_TENANT_UPDATE", updTenantErr, { module_key: moduleRow.key });
          throw new Error("USER_TENANT_UPDATE_FAILED");
        }
        tenantUpdatedForRollback = true;
      }
    } else {
      const { data: insTenant, error: insTenantErr } = await adminClient
        .from("user_tenants")
        .insert({ tenant_id: tenant.id, user_id: targetUserId, role: finalRole, is_active: finalIsActive })
        .select("id")
        .single();
      if (insTenantErr || !insTenant?.id) {
        logSafeStepFailure("PUT_UPDATE_USER", "USER_TENANT_INSERT", insTenantErr, { module_key: moduleRow.key });
        throw new Error("USER_TENANT_INSERT_FAILED");
      }
      createdTenantIdForRollback = insTenant.id;
    }

    const needsSingleUnitNormalization =
      (finalRole === "OPERADOR" || finalRole === "VISUALIZADOR") && activeExistingScopes.length > 1;

    // Uma edição cadastral sem alteração de escopo não deve tocar nas autorizações.
    if (existingModuleScopes.length === 0 || activateModule ||
        scopeResolution.explicitUnitIds !== null ||
        effectiveSecretariatId !== primaryOrFirstExistingScope?.secretariat_id ||
        effectiveUnitId !== primaryOrFirstExistingScope?.unit_id ||
        needsSingleUnitNormalization ||
        roleChanged) {
      await syncModuleScopesSafely(adminClient, {
        tenantId: tenant.id,
        userId: targetUserId,
        moduleKey: moduleRow.key,
        moduleId: moduleRow.id,
        finalRole,
        secretariatId: effectiveSecretariatId,
        unitId: effectiveUnitId,
        explicitUnitIds: scopeResolution.explicitUnitIds,
        activateModule,
        existingModuleScopes,
        insertedScopeIdsOut: insertedScopeIdsForRollback,
        updatedScopeSnapshotsOut: updatedScopeSnapshotsForRollback,
      });
    }
  } catch (err) {
    let rollbackFailed = false;

    // 1. Remover primeiro os escopos inseridos nesta execução para liberar chaves únicas e vínculo principal ativo.
    if (insertedScopeIdsForRollback.length > 0) {
      const { error: rbScopeErr } = await adminClient
        .from("user_access_scopes")
        .delete()
        .in("id", insertedScopeIdsForRollback);
      if (rbScopeErr) {
        rollbackFailed = true;
        logSafeStepFailure("PUT_ROLLBACK", "ROLLBACK_DELETE_INSERTED_SCOPES", rbScopeErr, { module_key: moduleRow.key });
      }
    }

    // 2. Restaurar primeiro snapshots que NÃO eram vínculo principal ativo (rebaixando/desativando promoções temporárias),
    //    e somente por último restaurar o snapshot que detinha is_active=true e is_primary_secretariat=true.
    const reversedSnapshots = [...updatedScopeSnapshotsForRollback].reverse();
    const nonActivePrimarySnapshots = reversedSnapshots.filter(
      (s) => !(s.is_active && s.is_primary_secretariat === true),
    );
    const activePrimarySnapshots = reversedSnapshots.filter(
      (s) => s.is_active && s.is_primary_secretariat === true,
    );

    for (const prevScope of nonActivePrimarySnapshots) {
      const { error: rbUpdScopeErr } = await adminClient
        .from("user_access_scopes")
        .update({
          secretariat_id: prevScope.secretariat_id,
          unit_id: prevScope.unit_id,
          is_active: prevScope.is_active,
          is_primary_secretariat: prevScope.is_primary_secretariat,
        })
        .eq("id", prevScope.id);
      if (rbUpdScopeErr) {
        rollbackFailed = true;
        logSafeStepFailure("PUT_ROLLBACK", "ROLLBACK_RESTORE_NON_PRIMARY_SCOPE", rbUpdScopeErr, {
          module_key: moduleRow.key,
        });
      }
    }

    for (const prevScope of activePrimarySnapshots) {
      const { error: rbUpdScopeErr } = await adminClient
        .from("user_access_scopes")
        .update({
          secretariat_id: prevScope.secretariat_id,
          unit_id: prevScope.unit_id,
          is_active: prevScope.is_active,
          is_primary_secretariat: prevScope.is_primary_secretariat,
        })
        .eq("id", prevScope.id);
      if (rbUpdScopeErr) {
        rollbackFailed = true;
        logSafeStepFailure("PUT_ROLLBACK", "ROLLBACK_RESTORE_PRIMARY_SCOPE", rbUpdScopeErr, {
          module_key: moduleRow.key,
        });
      }
    }

    if (createdTenantIdForRollback) {
      const { error: rbInsTenantErr } = await adminClient
        .from("user_tenants")
        .delete()
        .eq("id", createdTenantIdForRollback);
      if (rbInsTenantErr) {
        rollbackFailed = true;
        logSafeStepFailure("PUT_ROLLBACK", "ROLLBACK_DELETE_INSERTED_TENANT", rbInsTenantErr, {
          module_key: moduleRow.key,
        });
      }
    } else if (tenantUpdatedForRollback && existingTenantRow) {
      const { error: rbUpdTenantErr } = await adminClient
        .from("user_tenants")
        .update({
          role: existingTenantRow.role,
          is_active: existingTenantRow.is_active,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingTenantRow.id);
      if (rbUpdTenantErr) {
        rollbackFailed = true;
        logSafeStepFailure("PUT_ROLLBACK", "ROLLBACK_RESTORE_UPDATED_TENANT", rbUpdTenantErr, {
          module_key: moduleRow.key,
        });
      }
    }
    if (authUpdated) {
      const { error: rbAuthErr } = await adminClient.auth.admin.updateUserById(targetUserId, {
        email: currentEmail,
        user_metadata: currentMeta,
      });
      if (rbAuthErr) {
        rollbackFailed = true;
        logSafeStepFailure("PUT_ROLLBACK", "ROLLBACK_RESTORE_AUTH_USER", rbAuthErr, { module_key: moduleRow.key });
      }
    }

    if (rollbackFailed) {
      throw new HttpError(500, "Falha ao atualizar usuário e ao reverter parcialmente as alterações.");
    }
    if (err instanceof HttpError) throw err;
    throw new HttpError(500, "Não foi possível concluir a atualização do usuário.");
  }

  return jsonResponse({
    success: true,
    user_id: targetUserId,
    email: finalEmail,
    tenant_id: tenant.id,
    module_id: moduleRow.id,
    secretariat_id: effectiveSecretariatId,
  });
}

async function syncModuleScopesSafely(
  adminClient: SupabaseClient,
  params: {
    tenantId: string;
    userId: string;
    moduleKey: ModuleKey;
    moduleId: string;
    finalRole: string;
    secretariatId: string;
    unitId: string | null;
    explicitUnitIds: string[] | null;
    activateModule: boolean;
    existingModuleScopes: UserScopeRow[];
    insertedScopeIdsOut: string[];
    updatedScopeSnapshotsOut: UserScopeRow[];
  },
): Promise<void> {
  const {
    tenantId,
    userId,
    moduleKey,
    moduleId,
    finalRole,
    secretariatId,
    unitId,
    explicitUnitIds,
    activateModule,
    existingModuleScopes,
    insertedScopeIdsOut,
    updatedScopeSnapshotsOut,
  } = params;

  const recordSnapshot = (row: UserScopeRow) => {
    if (!updatedScopeSnapshotsOut.some((s) => s.id === row.id)) {
      updatedScopeSnapshotsOut.push({ ...row });
    }
  };

  const applyScopeUpdate = async (
    targetRow: UserScopeRow,
    patch: Partial<Pick<UserScopeRow, "secretariat_id" | "unit_id" | "is_active" | "is_primary_secretariat">>,
    step: string,
  ): Promise<void> => {
    const { error } = await adminClient
      .from("user_access_scopes")
      .update(patch)
      .eq("id", targetRow.id);
    if (error) {
      logSafeStepFailure("SYNC_MODULE_SCOPES", step, error, { module_key: moduleKey });
      throw new ScopeSyncStepError(step, error);
    }
    recordSnapshot(targetRow);
  };

  if (existingModuleScopes.length === 0) {
    const rawUnits = explicitUnitIds
      ? (finalRole === "OPERADOR" || finalRole === "VISUALIZADOR" ? [explicitUnitIds[0]] : explicitUnitIds)
      : [unitId];
    const targetUnits = Array.from(new Set(rawUnits));
    const rowsToInsert = targetUnits.map((uid, index) => ({
      tenant_id: tenantId,
      user_id: userId,
      module_id: moduleId,
      secretariat_id: secretariatId,
      unit_id: uid,
      is_active: true,
      is_primary_secretariat: index === 0,
    }));
    const { data: inserted, error } = await adminClient.from("user_access_scopes").insert(rowsToInsert).select("id");
    for (const r of inserted ?? []) {
      if (r?.id) insertedScopeIdsOut.push(r.id);
    }
    if (error || !inserted || inserted.length !== rowsToInsert.length) {
      logSafeStepFailure("SYNC_MODULE_SCOPES", "SCOPE_INITIAL_INSERT", error, { module_key: moduleKey });
      throw new ScopeSyncStepError("SCOPE_INITIAL_INSERT_FAILED", error);
    }
    return;
  }

  const hasAnyActiveModuleScope = existingModuleScopes.some((s) => s.is_active);
  // Somente preserva acesso ativo existente ou reativa mediante intenção explícita (activate_module === true).
  const targetActive = activateModule || hasAnyActiveModuleScope;

  if (moduleKey === "PLANEJAMENTO_ESTRATEGICO") {
    const matchingTarget = existingModuleScopes.find(
      (s) => s.secretariat_id === secretariatId && s.unit_id === unitId,
    );

    if (matchingTarget) {
      if (matchingTarget.is_active) {
        // Caso 1: a secretaria de destino já é um escopo ativo (ex.: secundária ativa promovida a principal).
        // Rebaixar primeiro qualquer vínculo principal anterior para não violar uq_user_access_scopes_primary_secretariat.
        for (const other of existingModuleScopes) {
          if (other.id !== matchingTarget.id && other.is_primary_secretariat === true) {
            await applyScopeUpdate(other, { is_primary_secretariat: false }, "PLANEJAMENTO_DEMOTE_PREVIOUS_PRIMARY");
          }
        }
        if (matchingTarget.is_primary_secretariat !== true) {
          await applyScopeUpdate(
            matchingTarget,
            { is_primary_secretariat: true, is_active: true },
            "PLANEJAMENTO_PROMOTE_EXISTING_SCOPE",
          );
        }
        return;
      }

      // Caso 2: já existe linha inativa para (secretariatId, unitId) — reutilizá-la sem duplicar (ux_user_access_scopes_no_unit / with_unit).
      // Primeiro desativar/rebaixar a principal ativa anterior e limpar flags principais residuais.
      const activePrimary = existingModuleScopes.find(
        (s) => s.id !== matchingTarget.id && s.is_active && s.is_primary_secretariat === true,
      );
      if (activePrimary) {
        await applyScopeUpdate(
          activePrimary,
          { is_active: false, is_primary_secretariat: false },
          "PLANEJAMENTO_DEACTIVATE_REPLACED_PRIMARY",
        );
      }
      for (const other of existingModuleScopes) {
        if (other.id !== matchingTarget.id && other.id !== activePrimary?.id && other.is_primary_secretariat === true) {
          await applyScopeUpdate(other, { is_primary_secretariat: false }, "PLANEJAMENTO_CLEAR_STRAY_PRIMARY");
        }
      }
      if (
        matchingTarget.is_active !== targetActive ||
        Boolean(matchingTarget.is_primary_secretariat) !== targetActive
      ) {
        await applyScopeUpdate(
          matchingTarget,
          { is_active: targetActive, is_primary_secretariat: targetActive },
          "PLANEJAMENTO_REACTIVATE_EXISTING_SCOPE",
        );
      }
      return;
    }

    // Caso 3: não existe linha (ativa nem inativa) para (secretariatId, unitId).
    const activePrimary = existingModuleScopes.find((s) => s.is_active && s.is_primary_secretariat === true);
    const firstInactive = existingModuleScopes.find((s) => !s.is_active);
    const rowToReuse = activePrimary ?? firstInactive ?? null;

    for (const other of existingModuleScopes) {
      if (other.id !== rowToReuse?.id && other.is_primary_secretariat === true) {
        await applyScopeUpdate(other, { is_primary_secretariat: false }, "PLANEJAMENTO_CLEAR_OTHER_PRIMARY");
      }
    }

    if (rowToReuse) {
      const nextActive = targetActive;
      await applyScopeUpdate(
        rowToReuse,
        {
          secretariat_id: secretariatId,
          unit_id: unitId,
          is_active: nextActive,
          is_primary_secretariat: nextActive,
        },
        "PLANEJAMENTO_UPDATE_PRIMARY_SCOPE",
      );
      return;
    }

    const { data: insRow, error: insErr } = await adminClient
      .from("user_access_scopes")
      .insert({
        tenant_id: tenantId,
        user_id: userId,
        module_id: moduleId,
        secretariat_id: secretariatId,
        unit_id: unitId,
        is_active: targetActive,
        is_primary_secretariat: targetActive,
      })
      .select("id")
      .single();
    if (insErr || !insRow?.id) {
      logSafeStepFailure("SYNC_MODULE_SCOPES", "PLANEJAMENTO_INSERT_PRIMARY_SCOPE", insErr, { module_key: moduleKey });
      throw new ScopeSyncStepError("PLANEJAMENTO_INSERT_PRIMARY_SCOPE", insErr);
    }
    insertedScopeIdsOut.push(insRow.id);
    return;
  }

  if (moduleKey === "FARMACIA") {
    const isSingleUnitRole = finalRole === "OPERADOR" || finalRole === "VISUALIZADOR";
    let desiredUnits: string[];

    if (explicitUnitIds && explicitUnitIds.length > 0) {
      desiredUnits = isSingleUnitRole ? [explicitUnitIds[0]] : Array.from(new Set(explicitUnitIds));
    } else if (isSingleUnitRole) {
      desiredUnits = [unitId!];
    } else {
      const activeUnitScopes = existingModuleScopes.filter(
        (s) => s.is_active && s.unit_id !== null && s.secretariat_id === secretariatId,
      );
      const activeMatchesTarget = activeUnitScopes.some((s) => s.unit_id === unitId);
      if (activeMatchesTarget) {
        const orderedActive = [...activeUnitScopes].sort((a, b) =>
          (b.is_primary_secretariat === true ? 1 : 0) - (a.is_primary_secretariat === true ? 1 : 0)
        );
        desiredUnits = Array.from(new Set(orderedActive.map((s) => s.unit_id!)));
      } else if (activeUnitScopes.length <= 1) {
        desiredUnits = [unitId!];
      } else {
        const orderedActive = [...activeUnitScopes].sort((a, b) =>
          (b.is_primary_secretariat === true ? 1 : 0) - (a.is_primary_secretariat === true ? 1 : 0)
        );
        desiredUnits = Array.from(new Set([...orderedActive.map((s) => s.unit_id!), unitId!]));
      }
    }

    // Preserva o vínculo principal atual se ele continuar entre as unidades desejadas; caso contrário elege a primeira unidade desejada.
    const currentActivePrimary = existingModuleScopes.find(
      (s) =>
        s.is_active &&
        s.is_primary_secretariat === true &&
        s.secretariat_id === secretariatId &&
        s.unit_id !== null &&
        desiredUnits.includes(s.unit_id),
    );
    const primaryUnitId = currentActivePrimary?.unit_id ?? desiredUnits[0];
    const desiredKeySet = new Set(desiredUnits.map((uid) => `${secretariatId}::${uid}`));
    const primaryKey = `${secretariatId}::${primaryUnitId}`;
    const updatedRowIds = new Set<string>();

    // Fase 1a: desativar e rebaixar primeiro quaisquer escopos fora do conjunto desejado,
    // liberando uq_user_access_scopes_primary_secretariat antes de ativar/inserir novos vínculos.
    for (const s of existingModuleScopes) {
      const key = `${s.secretariat_id ?? ""}::${s.unit_id ?? ""}`;
      if (!desiredKeySet.has(key) && (s.is_active || s.is_primary_secretariat === true)) {
        await applyScopeUpdate(
          s,
          { is_active: false, is_primary_secretariat: false },
          "FARMACIA_DEACTIVATE_REMOVED_SCOPE",
        );
        updatedRowIds.add(s.id);
      }
    }

    // Fase 1b: rebaixar escopos desejados que não são o principal mas possuíam is_primary_secretariat = true (ex.: vínculo inativo antigo).
    for (const s of existingModuleScopes) {
      const key = `${s.secretariat_id ?? ""}::${s.unit_id ?? ""}`;
      if (desiredKeySet.has(key) && key !== primaryKey && s.is_primary_secretariat === true) {
        await applyScopeUpdate(
          s,
          { is_active: targetActive, is_primary_secretariat: false },
          "FARMACIA_DEMOTE_NON_PRIMARY_SCOPE",
        );
        updatedRowIds.add(s.id);
      }
    }

    // Fase 2: reutilizar/reativar vínculos existentes (ativos ou inativos) e ajustar o único vínculo principal ativo.
    for (const uid of desiredUnits) {
      const existingForUnit = existingModuleScopes.find(
        (s) => s.secretariat_id === secretariatId && s.unit_id === uid,
      );
      if (!existingForUnit || updatedRowIds.has(existingForUnit.id)) continue;

      const wantActive = targetActive;
      const wantPrimary = wantActive ? uid === primaryUnitId : false;
      if (existingForUnit.is_active !== wantActive || Boolean(existingForUnit.is_primary_secretariat) !== wantPrimary) {
        await applyScopeUpdate(
          existingForUnit,
          { is_active: wantActive, is_primary_secretariat: wantPrimary },
          "FARMACIA_ACTIVATE_EXISTING_SCOPE",
        );
        updatedRowIds.add(existingForUnit.id);
      }
    }

    // Fase 3: inserir apenas as unidades desejadas que ainda não possuem registro (ativo nem inativo).
    for (const uid of desiredUnits) {
      const existingForUnit = existingModuleScopes.find(
        (s) => s.secretariat_id === secretariatId && s.unit_id === uid,
      );
      if (existingForUnit) continue;

      const wantActive = targetActive;
      const wantPrimary = wantActive ? uid === primaryUnitId : false;
      const { data: ins, error } = await adminClient
        .from("user_access_scopes")
        .insert({
          tenant_id: tenantId,
          user_id: userId,
          module_id: moduleId,
          secretariat_id: secretariatId,
          unit_id: uid,
          is_active: wantActive,
          is_primary_secretariat: wantPrimary,
        })
        .select("id")
        .single();
      if (error || !ins?.id) {
        logSafeStepFailure("SYNC_MODULE_SCOPES", "FARMACIA_INSERT_NEW_SCOPE", error, { module_key: moduleKey });
        throw new ScopeSyncStepError("FARMACIA_INSERT_NEW_SCOPE", error);
      }
      insertedScopeIdsOut.push(ins.id);
    }
    return;
  }

  // Demais módulos de escopo único (COMPRAS e LABORATORIO):
  // Reutilizar vínculo exato (inclusive se estiver inativo) e desativar/rebaixar extras antes de ativar o principal.
  const exactMatch = existingModuleScopes.find((s) => s.secretariat_id === secretariatId && s.unit_id === unitId);
  const activePrimary = existingModuleScopes.find((s) => s.is_active && s.is_primary_secretariat === true);
  const firstActive = existingModuleScopes.find((s) => s.is_active);
  const targetScope = exactMatch ?? activePrimary ?? firstActive ?? existingModuleScopes[0];

  for (const other of existingModuleScopes) {
    if (other.id !== targetScope.id && (other.is_active || other.is_primary_secretariat === true)) {
      await applyScopeUpdate(
        other,
        { is_active: false, is_primary_secretariat: false },
        "MODULE_DEACTIVATE_EXTRA_SCOPE",
      );
    }
  }

  const nextActive = targetActive;
  const nextPrimary = nextActive;
  if (
    targetScope.secretariat_id !== secretariatId ||
    targetScope.unit_id !== unitId ||
    targetScope.is_active !== nextActive ||
    Boolean(targetScope.is_primary_secretariat) !== nextPrimary
  ) {
    await applyScopeUpdate(
      targetScope,
      {
        secretariat_id: secretariatId,
        unit_id: unitId,
        is_active: nextActive,
        is_primary_secretariat: nextPrimary,
      },
      "MODULE_SCOPE_UPDATE",
    );
  }
}

async function handleDeleteModuleAccess(
  adminClient: SupabaseClient,
  requester: User,
  body: Record<string, unknown>,
): Promise<Response> {
  assertAllowedKeys(body, DELETE_ALLOWED_KEYS);

  if (!isValidUuid(body.user_id)) {
    throw new HttpError(400, "user_id, tenant_id e module_key (ou module_id) são obrigatórios para remoção de acesso.");
  }
  const targetUserId = body.user_id.trim();

  const tenant = await resolveAndValidateTenant(adminClient, body);
  const moduleRow = await resolveAndValidateModule(adminClient, body);
  const auth = await authorizeModuleAdmin(adminClient, requester.id, tenant.id, moduleRow);

  if (requester.id === targetUserId) {
    throw new HttpError(403, "Não é permitido remover o próprio acesso.");
  }

  const targetCtx = await fetchTargetUserContext(adminClient, targetUserId);

  if (body.email !== undefined && body.email !== null && body.email !== "") {
    const normalizedSentEmail = normalizeEmailValue(body.email);
    const actualEmail = (targetCtx.authUser.email ?? "").trim().toLowerCase();
    if (actualEmail && normalizedSentEmail !== actualEmail) {
      throw new HttpError(400, "Inconsistência entre user_id e email informados.");
    }
  }

  const targetIsSuperAdminAnywhere = targetCtx.allTenants.some(
    (t) => String(t.role ?? "").trim().toUpperCase() === "SUPERADMIN",
  );
  if (targetIsSuperAdminAnywhere && !auth.isSuperAdmin) {
    throw new HttpError(403, "Apenas SUPERADMIN pode gerenciar contas SUPERADMIN.");
  }

  const targetTenantRow = targetCtx.allTenants.find((t) => t.tenant_id === tenant.id) ?? null;
  if (!targetTenantRow) throw new HttpError(404, "Vínculo de destino não encontrado neste tenant.");
  assertTargetRoleManageable(auth, targetTenantRow.role);
  if (targetTenantRow && String(targetTenantRow.role ?? "").trim().toUpperCase() === "SUPERADMIN") {
    await assertNotRemovingLastSuperAdmin(adminClient, tenant.id, targetUserId);
  }

  const targetModuleScopes = targetCtx.allScopes.filter(
    (s) => s.tenant_id === tenant.id && s.module_id === moduleRow.id,
  );
  if (targetModuleScopes.length === 0) {
    throw new HttpError(404, "O usuário não possui vínculo de acesso neste módulo.");
  }

  assertExistingModuleScopesManageable(auth, moduleRow.key, targetModuleScopes);

  const otherRemainingActiveScopesInTenant = targetCtx.allScopes.filter(
    (s) => s.tenant_id === tenant.id && s.module_id !== moduleRow.id && s.is_active === true,
  );

  const scopeIdsToRemove = targetModuleScopes.map((s) => s.id);
  const { error: delScopesErr } = await adminClient.from("user_access_scopes").delete().in("id", scopeIdsToRemove);
  if (delScopesErr) {
    console.error("[manage-user] DELETE module scopes error:", delScopesErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Não foi possível remover o escopo do usuário no módulo.");
  }

  let tenantSuspended = false;
  if (
    otherRemainingActiveScopesInTenant.length === 0 &&
    targetTenantRow &&
    targetTenantRow.is_active &&
    String(targetTenantRow.role ?? "").trim().toUpperCase() !== "SUPERADMIN"
  ) {
    const { error: suspendErr } = await adminClient
      .from("user_tenants")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("id", targetTenantRow.id);

    if (suspendErr) {
      const restoreRows = targetModuleScopes.map((s) => ({
        id: s.id,
        tenant_id: s.tenant_id,
        user_id: s.user_id,
        module_id: s.module_id,
        secretariat_id: s.secretariat_id,
        unit_id: s.unit_id,
        is_active: s.is_active,
        is_primary_secretariat: s.is_primary_secretariat,
      }));
      const { error: rbErr } = await adminClient.from("user_access_scopes").insert(restoreRows);
      if (rbErr) {
        console.error("[manage-user] DELETE rollback scopes error:", rbErr.code ?? "UNKNOWN");
        throw new HttpError(500, "Falha parcial ao remover acesso: não foi possível restaurar os escopos.");
      }
      throw new HttpError(500, "Falha ao bloquear o vínculo do tenant após remoção do último módulo.");
    }
    tenantSuspended = true;
  }

  return jsonResponse({
    success: true,
    user_id: targetUserId,
    tenant_id: tenant.id,
    module_id: moduleRow.id,
    tenant_suspended: tenantSuspended,
  });
}

async function handlePatchSetUserStatus(
  adminClient: SupabaseClient,
  requester: User,
  body: Record<string, unknown>,
): Promise<Response> {
  assertAllowedKeys(body, PATCH_STATUS_ALLOWED_KEYS);

  if (!isValidUuid(body.user_id)) throw new HttpError(400, "user_id válido é obrigatório.");
  if (typeof body.is_active !== "boolean") throw new HttpError(400, "Campo is_active booleano é obrigatório.");

  const targetUserId = body.user_id.trim();
  const nextIsActive = body.is_active;

  if (requester.id === targetUserId) {
    throw new HttpError(403, "Não é permitido alterar o próprio status de acesso.");
  }

  const tenant = await resolveAndValidateTenant(adminClient, body);
  const moduleRow = await resolveAndValidateModule(adminClient, body);
  const auth = await authorizeModuleAdmin(adminClient, requester.id, tenant.id, moduleRow);

  const targetCtx = await fetchTargetUserContext(adminClient, targetUserId);
  const targetTenantsInCurrent = targetCtx.allTenants.filter((t) => t.tenant_id === tenant.id);
  if (targetTenantsInCurrent.length !== 1) {
    throw new HttpError(404, "Vínculo do usuário no tenant não encontrado ou inconsistente.");
  }
  const targetTenantRow = targetTenantsInCurrent[0];
  assertTargetRoleManageable(auth, targetTenantRow.role);

  const targetIsSuperAdminAnywhere = targetCtx.allTenants.some(
    (t) => String(t.role ?? "").trim().toUpperCase() === "SUPERADMIN",
  );
  if (targetIsSuperAdminAnywhere && !auth.isSuperAdmin) {
    throw new HttpError(403, "Apenas SUPERADMIN pode alterar o status de contas SUPERADMIN.");
  }
  if (String(targetTenantRow.role ?? "").trim().toUpperCase() === "SUPERADMIN" && !nextIsActive) {
    await assertNotRemovingLastSuperAdmin(adminClient, tenant.id, targetUserId);
  }

  const targetModuleScopes = targetCtx.allScopes.filter(
    (s) => s.tenant_id === tenant.id && s.module_id === moduleRow.id,
  );
  if (targetModuleScopes.length === 0 && !targetIsSuperAdminAnywhere) {
    throw new HttpError(404, "O usuário de destino não pertence ao módulo informado.");
  }

  assertExistingModuleScopesManageable(auth, moduleRow.key, targetModuleScopes);

  const otherTenantRows = targetCtx.allTenants.filter((t) => t.tenant_id !== tenant.id);
  if (nextIsActive && otherTenantRows.some((t) => t.is_active === true)) {
    throw new HttpError(409, "O usuário já possui vínculo ativo em outro tenant; ativação simultânea comprometeria o login.");
  }

  const otherActiveModulesInTenant = targetCtx.allScopes.filter(
    (s) => s.tenant_id === tenant.id && s.module_id !== moduleRow.id,
  );
  if (!auth.isSuperAdmin && (otherTenantRows.length > 0 || otherActiveModulesInTenant.length > 0)) {
    throw new HttpError(403, "Conta compartilhada com outros módulos ou tenants: alteração global de status exige SUPERADMIN.");
  }

  const { error: updErr } = await adminClient
    .from("user_tenants")
    .update({ is_active: nextIsActive, updated_at: new Date().toISOString() })
    .eq("id", targetTenantRow.id);
  if (updErr) {
    console.error("[manage-user] PATCH status update error:", updErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Não foi possível atualizar o status do usuário.");
  }

  return jsonResponse({ success: true, user_id: targetUserId, tenant_id: tenant.id, is_active: nextIsActive });
}

async function handlePatchLabProfessionalData(
  adminClient: SupabaseClient,
  requester: User,
  body: Record<string, unknown>,
): Promise<Response> {
  assertAllowedKeys(body, PATCH_LAB_PROF_ALLOWED_KEYS);

  if (!isValidUuid(body.user_id)) throw new HttpError(400, "user_id válido é obrigatório.");
  const targetUserId = body.user_id.trim();

  const hasCrbm = body.crbm !== undefined;
  const hasSignaturePath = body.signature_path !== undefined;
  if (!hasCrbm && !hasSignaturePath) {
    throw new HttpError(400, "Informe ao menos crbm ou signature_path para atualização.");
  }

  const tenant = await resolveAndValidateTenant(adminClient, body);
  const labModule = await resolveAndValidateModule(adminClient, { module_key: "LABORATORIO" });
  const auth = await authorizeModuleAdmin(adminClient, requester.id, tenant.id, labModule);

  const targetCtx = await fetchTargetUserContext(adminClient, targetUserId);
  const targetTenantsInCurrent = targetCtx.allTenants.filter((t) => t.tenant_id === tenant.id);
  if (targetTenantsInCurrent.length !== 1) {
    throw new HttpError(404, "Usuário não encontrado no tenant informado.");
  }
  const targetTenantRow = targetTenantsInCurrent[0];

  if (String(targetTenantRow.role ?? "").trim().toUpperCase() !== "BIOMEDICO") {
    throw new HttpError(400, "Dados profissionais (CRBM e assinatura) só podem ser registrados para usuários com perfil BIOMEDICO.");
  }

  const targetLabScopes = targetCtx.allScopes.filter(
    (s) => s.tenant_id === tenant.id && s.module_id === labModule.id,
  );
  if (targetLabScopes.length === 0) {
    throw new HttpError(400, "O usuário de destino não possui vínculo com o módulo Laboratório.");
  }

  assertExistingModuleScopesManageable(auth, "LABORATORIO", targetLabScopes);

  const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() };

  if (hasCrbm) {
    if (typeof body.crbm !== "string" || !body.crbm.trim()) throw new HttpError(400, "CRBM inválido.");
    const trimmedCrbm = body.crbm.trim();
    if (trimmedCrbm.length > 60) throw new HttpError(400, "CRBM excede o tamanho máximo permitido.");
    updateData.crbm = trimmedCrbm;
  }

  if (hasSignaturePath) {
    if (typeof body.signature_path !== "string" || !body.signature_path.trim()) {
      throw new HttpError(400, "signature_path inválido.");
    }
    const rawPath = body.signature_path.trim();
    if (
      rawPath.includes(":") ||
      rawPath.includes("..") ||
      rawPath.includes("\\") ||
      rawPath.includes("//") ||
      rawPath.startsWith("/")
    ) {
      throw new HttpError(400, "Caminho de assinatura inválido.");
    }

    const expectedPrefix = `${tenant.id}/${targetUserId}/`;
    if (!rawPath.startsWith(expectedPrefix)) {
      throw new HttpError(403, "O caminho da assinatura não pertence ao tenant e ao usuário de destino.");
    }

    const fileName = rawPath.slice(expectedPrefix.length);
    if (!fileName || fileName.includes("/") || !SIGNATURE_FILENAME_REGEX.test(fileName)) {
      throw new HttpError(400, "Formato de arquivo de assinatura inválido.");
    }

    const { data: bucketFiles, error: listErr } = await adminClient.storage
      .from("laboratorio-assinaturas")
      .list(`${tenant.id}/${targetUserId}`, { limit: 100, search: fileName });
    if (listErr) {
      console.error("[manage-user] storage signature verify error");
      throw new HttpError(500, "Não foi possível verificar o arquivo de assinatura no bucket laboratorio-assinaturas.");
    }
    if (!(bucketFiles ?? []).some((f) => f.name === fileName)) {
      throw new HttpError(400, "Arquivo de assinatura não encontrado no bucket para este usuário e tenant.");
    }

    updateData.signature_path = rawPath;
  }

  const { error: updErr } = await adminClient.from("user_tenants").update(updateData).eq("id", targetTenantRow.id);
  if (updErr) {
    console.error("[manage-user] PATCH lab prof update error:", updErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Não foi possível salvar os dados profissionais do biomédico.");
  }

  return jsonResponse({ success: true, user_id: targetUserId, tenant_id: tenant.id });
}

async function handlePatchOwnFarmaciaUnit(
  adminClient: SupabaseClient,
  requester: User,
  body: Record<string, unknown>,
): Promise<Response> {
  assertAllowedKeys(body, PATCH_FARMACIA_UNIT_ALLOWED_KEYS);

  const hasUnitId = body.unit_id !== undefined && body.unit_id !== null && body.unit_id !== "";
  const hasUnitName = body.unit_name !== undefined && body.unit_name !== null && body.unit_name !== "";
  if (!hasUnitId && !hasUnitName) {
    throw new HttpError(400, "Informe unit_id ou unit_name da unidade desejada.");
  }

  const { data: activeTenantLinks, error: tenantErr } = await adminClient
    .from("user_tenants")
    .select("id, tenant_id, user_id, role, is_active")
    .eq("user_id", requester.id)
    .eq("is_active", true);
  if (tenantErr) {
    console.error("[manage-user] own unit user_tenants error:", tenantErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao consultar vínculo do usuário.");
  }
  if (!activeTenantLinks || activeTenantLinks.length !== 1) {
    throw new HttpError(403, "Usuário sem vínculo ativo único no tenant.");
  }

  const requesterTenant = activeTenantLinks[0] as UserTenantRow;
  const tenantId = requesterTenant.tenant_id;

  if (
    (body.tenant_id !== undefined && body.tenant_id !== null && body.tenant_id !== "") ||
    (body.tenant_slug !== undefined && body.tenant_slug !== null && body.tenant_slug !== "")
  ) {
    const validatedTenant = await resolveAndValidateTenant(adminClient, body);
    if (validatedTenant.id !== tenantId) {
      throw new HttpError(403, "Tenant informado não corresponde ao vínculo ativo do usuário.");
    }
  }

  const requesterRole = String(requesterTenant.role ?? "").trim().toUpperCase();
  if (!["ADMIN", "GESTOR", "OPERADOR"].includes(requesterRole)) {
    throw new HttpError(403, "A troca de unidade operacional da Farmácia é restrita aos perfis operacionais autorizados.");
  }

  const farmaciaModule = await resolveAndValidateModule(adminClient, { module_key: "FARMACIA" });

  const { data: farmaciaScopes, error: scopesErr } = await adminClient
    .from("user_access_scopes")
    .select("id, tenant_id, user_id, module_id, secretariat_id, unit_id, is_active")
    .eq("user_id", requester.id)
    .eq("tenant_id", tenantId)
    .eq("module_id", farmaciaModule.id)
    .eq("is_active", true);
  if (scopesErr) {
    console.error("[manage-user] own unit scopes error:", scopesErr.code ?? "UNKNOWN");
    throw new HttpError(500, "Erro interno ao consultar escopos da Farmácia.");
  }
  if (!farmaciaScopes || farmaciaScopes.length === 0) {
    throw new HttpError(403, "Usuário não possui acesso ativo ao módulo Farmácia.");
  }

  const { data: tenantSecretariats, error: secErr } = await adminClient
    .from("secretariats")
    .select("id")
    .eq("tenant_id", tenantId);
  if (secErr || !tenantSecretariats || tenantSecretariats.length === 0) {
    throw new HttpError(500, "Erro interno ao validar secretarias do tenant.");
  }
  const tenantSecretariatIds = tenantSecretariats.map((s) => s.id);

  let unitById: UnitRow | null = null;
  let unitByName: UnitRow | null = null;

  if (hasUnitId) {
    if (!isValidUuid(body.unit_id)) throw new HttpError(400, "unit_id inválido.");
    const { data: uData, error: uErr } = await adminClient
      .from("units")
      .select("id, name, secretariat_id")
      .eq("id", body.unit_id.trim())
      .in("secretariat_id", tenantSecretariatIds)
      .maybeSingle();
    if (uErr) throw new HttpError(500, "Erro interno ao validar unidade.");
    if (!uData) throw new HttpError(400, "Unidade operacional inválida para este tenant.");
    unitById = uData as UnitRow;
  }

  if (hasUnitName) {
    if (typeof body.unit_name !== "string" || !body.unit_name.trim()) {
      throw new HttpError(400, "unit_name inválido.");
    }
    const targetNameLower = body.unit_name.trim().toLowerCase();
    const { data: uRows, error: uErr } = await adminClient
      .from("units")
      .select("id, name, secretariat_id")
      .in("secretariat_id", tenantSecretariatIds);
    if (uErr) throw new HttpError(500, "Erro interno ao consultar unidades.");
    const matches = (uRows ?? []).filter((u) => String(u.name ?? "").trim().toLowerCase() === targetNameLower);
    if (matches.length !== 1) throw new HttpError(400, "Unidade operacional informada pelo nome não foi localizada.");
    unitByName = matches[0] as UnitRow;
  }

  if (unitById && unitByName && unitById.id !== unitByName.id) {
    throw new HttpError(400, "Inconsistência entre unit_id e unit_name.");
  }

  const resolvedUnit = (unitById ?? unitByName)!;
  const authorizedUnitIds = new Set(farmaciaScopes.map((s) => s.unit_id).filter((id): id is string => Boolean(id)));

  if (!authorizedUnitIds.has(resolvedUnit.id)) {
    throw new HttpError(
      403,
      "A unidade solicitada não pertence ao conjunto de unidades previamente autorizadas para o seu usuário.",
    );
  }

  return jsonResponse({
    success: true,
    user_id: requester.id,
    tenant_id: tenantId,
    unit_id: resolvedUnit.id,
    unit_name: resolvedUnit.name,
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    return errorResponse(405, "Método HTTP não permitido.");
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const envSharedTempPassword = Deno.env.get("GPI_TEMP_PASSWORD") ?? undefined;

    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      console.error("[manage-user] missing required server env configuration");
      return errorResponse(500, "Erro interno de configuração do servidor.");
    }

    const clientOptions = {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    };

    const anonClient = createClient(supabaseUrl, supabaseAnonKey, clientOptions);
    const requester = await authenticateRequester(req, anonClient, supabaseAnonKey, serviceRoleKey);

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return errorResponse(400, "Corpo da requisição não contém JSON válido.");
    }
    if (!isPlainObject(rawBody)) {
      return errorResponse(400, "Estrutura do payload inválida.");
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, clientOptions);

    if (req.method === "POST") {
      return await handlePostCreateUser(adminClient, requester, rawBody, envSharedTempPassword);
    }
    if (req.method === "PUT") {
      return await handlePutUpdateUser(adminClient, requester, rawBody);
    }
    if (req.method === "DELETE") {
      return await handleDeleteModuleAccess(adminClient, requester, rawBody);
    }
    if (req.method === "PATCH") {
      const action = typeof rawBody.action === "string" ? (rawBody.action.trim() as PatchAction) : "";
      if (action === "set_user_status") {
        return await handlePatchSetUserStatus(adminClient, requester, rawBody);
      }
      if (action === "update_lab_professional_data") {
        return await handlePatchLabProfessionalData(adminClient, requester, rawBody);
      }
      if (action === "change_own_farmacia_unit") {
        return await handlePatchOwnFarmaciaUnit(adminClient, requester, rawBody);
      }
      return errorResponse(400, "Ação PATCH inválida ou não suportada.");
    }

    return errorResponse(405, "Método HTTP não permitido.");
  } catch (err) {
    if (err instanceof HttpError) {
      return errorResponse(err.status, err.message);
    }
    console.error("[manage-user] unhandled internal exception");
    return errorResponse(500, "Erro interno ao processar gerenciamento de usuário.");
  }
});
