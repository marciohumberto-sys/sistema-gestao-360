import { supabase } from '../../lib/supabase';

class PlanejamentoService {
    async getRawDashboardData(tenantId: string) {
        if (!tenantId) return null;

        const MODULE_ID = '2d53a6f6-5638-45bc-a87e-1ab5d88d6134';

        const [
            { data: actions, error: errActions },
            { data: updates, error: errUpdates },
            { data: issues, error: errIssues },
            { data: axes, error: errAxes },
            { data: objectives, error: errObjectives },
            { data: actionObjectives, error: errActObjs },
            { data: secretariats, error: errSecs },
            { data: actionSecretariats, error: errActSecs }
        ] = await Promise.all([
            supabase.from('planning_actions').select('*, planning_axes(id, name)').eq('tenant_id', tenantId).eq('module_id', MODULE_ID),
            supabase.from('planning_action_updates').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false }),
            supabase.from('planning_action_issues').select('*').eq('tenant_id', tenantId),
            supabase.from('planning_axes').select('*').eq('tenant_id', tenantId).order('display_order', { ascending: true }),
            supabase.from('planning_objectives').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('display_order', { ascending: true }),
            supabase.from('planning_action_objectives').select('*'),
            supabase.from('secretariats').select('*').eq('tenant_id', tenantId),
            supabase.from('planning_action_secretariats').select('*').eq('tenant_id', tenantId)
        ]);

        if (errActions)    { console.error('Erro ações:', errActions);             throw errActions;    }
        if (errUpdates)    { console.error('Erro updates:', errUpdates);           throw errUpdates;    }
        if (errIssues)     { console.error('Erro issues:', errIssues);             throw errIssues;     }
        if (errAxes)       { console.error('Erro axes:', errAxes);                 throw errAxes;       }
        if (errObjectives) { console.error('Erro objectives:', errObjectives);     throw errObjectives; }
        if (errActObjs)    { console.error('Erro action_objectives:', errActObjs); }
        if (errSecs)       { console.error('Erro secs:', errSecs);                 throw errSecs;       }
        if (errActSecs)    { console.error('Erro action_secretariats:', errActSecs); }

        return {
            actions: actions || [],
            updates: updates || [],
            issues: issues || [],
            axes: axes || [],
            objectives: objectives || [],
            actionObjectives: actionObjectives || [],
            secretariats: secretariats || [],
            actionSecretariats: actionSecretariats || []
        };
    }

    computeDashboardData(rawData: any, filters?: any) {
        if (!rawData) return null;

        const { actions, updates, issues, axes, objectives, actionObjectives, secretariats, actionSecretariats } = rawData;

        // Apply filters (secretaria e período comuns; filtro de eixo aplicado às ações dos widgets
        // operacionais e aos objetivos ativos do eixo para manter paridade com o Plano Estratégico)
        let actionsByScopeAndPeriod = actions || [];

        if (filters?.secretariaId && filters.secretariaId !== 'todas') {
            if (filters.secretariaId === 'todas_minhas' && Array.isArray(filters.allowedSecretariatIds)) {
                actionsByScopeAndPeriod = actionsByScopeAndPeriod.filter((a: any) => {
                    const isMain = filters.allowedSecretariatIds.includes(a.secretariat_id);
                    const isParticipant = actionSecretariats.some((as: any) => as.action_id === a.id && filters.allowedSecretariatIds.includes(as.secretariat_id));
                    return isMain || isParticipant;
                });
            } else {
                actionsByScopeAndPeriod = actionsByScopeAndPeriod.filter((a: any) => {
                    const isMain = a.secretariat_id === filters.secretariaId;
                    const isParticipant = actionSecretariats.some((as: any) => as.action_id === a.id && as.secretariat_id === filters.secretariaId);
                    return isMain || isParticipant;
                });
            }
        }

        if (filters?.periodo && filters.periodo !== 'todos') {
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            let startDate = new Date(0);
            let endDate = new Date(today.getFullYear() + 10, 0, 1);

            if (filters.periodo === 'este-mes') {
                startDate = new Date(today.getFullYear(), today.getMonth(), 1);
                endDate = new Date(today.getFullYear(), today.getMonth() + 1, 0, 23, 59, 59);
            } else if (filters.periodo === 'ultimos-30') {
                startDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30);
                endDate = new Date();
                endDate.setHours(23, 59, 59, 999);
            } else if (filters.periodo === 'ultimos-6') {
                startDate = new Date(today.getFullYear(), today.getMonth() - 6, today.getDate());
                endDate = new Date();
                endDate.setHours(23, 59, 59, 999);
            } else if (filters.periodo === 'este-ano') {
                startDate = new Date(today.getFullYear(), 0, 1);
                endDate = new Date(today.getFullYear(), 11, 31, 23, 59, 59);
            }

            actionsByScopeAndPeriod = actionsByScopeAndPeriod.filter((a: any) => {
                const rawDate = a.due_date || a.completion_date || a.created_at;
                if (!rawDate) return true; // fallback
                const actionDate = new Date(rawDate);
                return actionDate >= startDate && actionDate <= endDate;
            });
        }

        let filteredActions = actionsByScopeAndPeriod;
        if (filters?.eixoId && filters.eixoId !== 'todos') {
            filteredActions = filteredActions.filter((a: any) => a.axis_id === filters.eixoId);
        }

        const safeActions          = filteredActions;
        const safeUpdates          = updates;
        const safeIssues           = issues;
        const safeAxes             = axes || [];
        const safeObjectives       = objectives || [];
        const safeActionObjectives = actionObjectives || [];
        const safeSecretariats     = secretariats;

        // ── 1. Pré-processar issues (entraves ativos: tudo exceto RESOLVIDO) ──
        const openIssues = safeIssues.filter(i => i.status !== 'RESOLVIDO');

        // ── 2. Mapa de ações com risco calculado ─────────────────────────────
        const actionsMap = new Map<string, any>();
        let emAndamento   = 0;
        let concluidas    = 0;
        let emRiscoCount  = 0;

        safeActions.forEach(action => {
            if (action.status === 'EM_ANDAMENTO') emAndamento++;
            if (action.status === 'CONCLUIDA')    concluidas++;

            const actionOpenIssues = openIssues.filter(i => i.action_id === action.id);
            const hasCritical = actionOpenIssues.some(i => i.severity === 'CRITICA' || i.severity === 'ALTA');
            const hasWarning  = actionOpenIssues.some(i => i.severity === 'MEDIA' || i.severity === 'BAIXA');

            let riskStatus = 'OK';
            if (action.status === 'EM_RISCO' || hasCritical) {
                riskStatus = 'CRITICO';
            } else if (hasWarning) {
                riskStatus = 'ATENCAO';
            }

            if (action.status === 'EM_RISCO') emRiscoCount++;

            actionsMap.set(action.id, {
                ...action,
                riskStatus,
                openIssuesCount: actionOpenIssues.length,
            });
        });

        // ── 3. KPIs adicionais ───────────────────────────────────────────────
        // Ações sem NENHUMA atualização
        const actionIdsComUpdate = new Set(safeUpdates.map(u => u.action_id));
        const semAtualizacao = safeActions.filter(a =>
            !actionIdsComUpdate.has(a.id) &&
            a.status !== 'CONCLUIDA' &&
            a.status !== 'CANCELADA'
        ).length;

        // Ações com prazo vencido ou nos próximos 30 dias (excluindo concluídas/canceladas)
        const hoje = new Date();
        const em30dias = new Date(hoje.getTime() + 30 * 24 * 60 * 60 * 1000);
        const prazoVencido = safeActions.filter(a => {
            if (!a.due_date) return false;
            if (a.status === 'CONCLUIDA' || a.status === 'CANCELADA') return false;
            const prazo = new Date(a.due_date);
            return prazo <= em30dias; // inclui vencidos e próximos 30 dias
        }).length;

        const kpis = {
            totalAcoes: safeActions.length,
            emAndamento,
            concluidas,
            emRisco: emRiscoCount,
            semAtualizacao,
            prazoVencido,
        };

        // ── 4. Evolução dos Objetivos (acumulado por semestre/ano) ────────────
        // Regra oficial validada com a Secretaria de Planejamento:
        // - Fonte de vínculos: planning_action_objectives (objetivos principais e relacionados).
        // - Universo: somente objetivos ativos (de eixos ativos) e ações do tenant/módulo permitidas.
        // - Deduplicação estrita por objective_id.
        // - Objetivo iniciado: possui pelo menos 1 ação vinculada, independentemente do status
        //   da ação (inclusive NAO_INICIADA).
        // - Série histórica: usa apenas start_date existentes (se menor ano <= 2024, considera 2025),
        //   sem substituir automaticamente por created_at.
        const parseDateToTimestamp = (dateVal: any): number | null => {
            if (!dateVal) return null;
            if (typeof dateVal === 'string') {
                const match = dateVal.match(/^(\d{4})-(\d{2})-(\d{2})/);
                if (match) {
                    const [, y, m, d] = match;
                    return new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999).getTime();
                }
            }
            const dt = new Date(dateVal);
            return isNaN(dt.getTime()) ? null : dt.getTime();
        };

        const parseDateToYear = (dateVal: any): number | null => {
            const ts = parseDateToTimestamp(dateVal);
            if (ts === null) return null;
            return new Date(ts).getFullYear();
        };

        const EVOLUCAO_PERIODOS = [
            { name: '2024/S2', endTimestamp: new Date(2024, 11, 31, 23, 59, 59, 999).getTime() },
            { name: '2025/S1', endTimestamp: new Date(2025, 5, 30, 23, 59, 59, 999).getTime() },
            { name: '2025/S2', endTimestamp: new Date(2025, 11, 31, 23, 59, 59, 999).getTime() },
            { name: '2026/S1', endTimestamp: new Date(2026, 5, 30, 23, 59, 59, 999).getTime() },
            { name: '2026/S2', endTimestamp: new Date(2026, 11, 31, 23, 59, 59, 999).getTime() },
            { name: '2027',    endTimestamp: new Date(2027, 11, 31, 23, 59, 59, 999).getTime() },
            { name: '2028',    endTimestamp: new Date(2028, 11, 31, 23, 59, 59, 999).getTime() },
        ];

        // Eixos ativos do tenant
        const activeAxisIds = new Set<string>(
            safeAxes
                .filter((ax: any) => ax?.id && ax.is_active !== false)
                .map((ax: any) => ax.id)
        );

        // Objetivos ativos deduplicados por ID (respeitando filtro de eixo quando selecionado)
        const scopedObjectivesMap = new Map<string, any>();
        safeObjectives.forEach((obj: any) => {
            if (!obj?.id || obj.is_active === false) return;
            if (activeAxisIds.size > 0 && !activeAxisIds.has(obj.axis_id)) return;
            if (filters?.eixoId && filters.eixoId !== 'todos' && obj.axis_id !== filters.eixoId) return;
            if (!scopedObjectivesMap.has(obj.id)) {
                scopedObjectivesMap.set(obj.id, obj);
            }
        });

        // Ações elegíveis do tenant e módulo (já filtradas por permissões/secretaria e período)
        const eligibleActionsMap = new Map<string, any>();
        actionsByScopeAndPeriod.forEach((action: any) => {
            if (action?.id) {
                eligibleActionsMap.set(action.id, action);
            }
        });

        // Agrupar ações vinculadas por objective_id via planning_action_objectives
        // (inclui principais e relacionados; deduplica por objective_id e por action_id)
        const objetivosActionsMap = new Map<string, Map<string, any>>();
        safeActionObjectives.forEach((link: any) => {
            const objId = link?.objective_id;
            const actId = link?.action_id;
            if (!objId || !actId) return;
            if (!scopedObjectivesMap.has(objId)) return;

            const action = eligibleActionsMap.get(actId);
            if (!action) return;

            if (!objetivosActionsMap.has(objId)) {
                objetivosActionsMap.set(objId, new Map<string, any>());
            }
            objetivosActionsMap.get(objId)!.set(actId, action);
        });

        // Total dinâmico de objetivos ativos no escopo selecionado
        const totalObjetivosPlano = scopedObjectivesMap.size;

        const objetivosSemDataInicio: Array<{ id: string; title: string }> = [];

        // Para cada objetivo com ações vinculadas, calcular startTs a partir das start_date válidas
        // (sem restrição de status da ação e sem substituir por created_at).
        // Regra validada com a Secretaria: ações concluídas NÃO representam
        // objetivo concluído. A série "concluídos" permanece 0 em todos os períodos.
        const objetivosInfo = Array.from(objetivosActionsMap.entries()).map(([objId, acoesMap]) => {
            const acoes = Array.from(acoesMap.values());

            let startTs: number | null = null;
            const datasValidas = acoes
                .map((a: any) => ({
                    ts: parseDateToTimestamp(a.start_date),
                    yr: parseDateToYear(a.start_date),
                }))
                .filter((x: any) => x.ts !== null && x.yr !== null);

            if (datasValidas.length > 0) {
                // Ajuste: se o menor ano for <= 2024, usar 01/01/2025
                const minYear = Math.min(...datasValidas.map((x: any) => x.yr as number));
                if (minYear <= 2024) {
                    startTs = new Date(2025, 0, 1, 0, 0, 0, 0).getTime();
                } else {
                    startTs = Math.min(...datasValidas.map((x: any) => x.ts as number));
                }
            } else {
                const objMeta = scopedObjectivesMap.get(objId);
                objetivosSemDataInicio.push({
                    id: objId,
                    title: objMeta?.title || objId,
                });
            }

            return { objId, startTs };
        });

        if (objetivosSemDataInicio.length > 0) {
            console.warn(
                `[Planejamento][Dashboard] ${objetivosSemDataInicio.length} objetivo(s) iniciado(s) possuem vínculo de ação sem start_date válida e não foram projetados na série semestral:`,
                objetivosSemDataInicio
            );
        }

        // Situação atual: mesma regra dos sete eixos do Plano Estratégico
        // (objetivos ativos com >= 1 ação vinculada, sem depender da exibição de anos futuros)
        const iniciadosAtual = objetivosActionsMap.size;
        const naoIniciadosAtual = Math.max(0, totalObjetivosPlano - iniciadosAtual);

        const situacaoAtual = {
            iniciadas: iniciadosAtual,
            concluidas: 0,
            naoIniciadas: naoIniciadosAtual,
            total: totalObjetivosPlano,
            semDataInicioCount: objetivosSemDataInicio.length,
            objetivosSemDataInicio,
        };

        const execucao = EVOLUCAO_PERIODOS.map(p => {
            let iniciadasAcumuladas = 0;

            objetivosInfo.forEach(({ startTs }) => {
                if (startTs !== null && startTs <= p.endTimestamp) {
                    iniciadasAcumuladas++;
                }
            });

            // Concluídos = 0 (validado com a Secretaria).
            const naoIniciadasRestantes = Math.max(0, totalObjetivosPlano - iniciadasAcumuladas);

            return {
                name: p.name,
                iniciadas: iniciadasAcumuladas,
                concluidas: 0,
                naoIniciadas: naoIniciadasRestantes,
                total: totalObjetivosPlano,
            };
        });

        // ── 5. Distribuição por Eixo ─────────────────────────────────────────
        const distribuicaoPorEixoMap = new Map();
        
        const axesMap = new Map<string, string>();
        if (safeAxes && Array.isArray(safeAxes)) {
            safeAxes.forEach((ax: any) => {
                if (ax.id) axesMap.set(ax.id, ax.name || 'Sem eixo');
            });
        }

        safeActions.forEach((action: any) => {
            const eixoNome =
                action.planning_axes?.name ||
                action.axis?.name ||
                action.axis_name ||
                action.eixo ||
                action.eixoNome ||
                (action.axis_id ? (axesMap.get(action.axis_id) || "Sem eixo") : "Sem eixo");

            distribuicaoPorEixoMap.set(
                eixoNome,
                (distribuicaoPorEixoMap.get(eixoNome) || 0) + 1
            );
        });

        const distribuicaoEixos = Array.from(distribuicaoPorEixoMap.entries())
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);

        // ── 6. Problemas Críticos ────────────────────────────────────────────
        const problemasCriticos = openIssues
            .filter(i => i.severity === 'ALTA' || i.severity === 'CRITICA')
            .sort((a, b) => {
                // 1. CRITICA primeiro
                if (a.severity === 'CRITICA' && b.severity !== 'CRITICA') return -1;
                if (a.severity !== 'CRITICA' && b.severity === 'CRITICA') return 1;
                // 3. mais recente primeiro (created_at desc)
                return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
            })
            .map(i => {
                const acao = actionsMap.get(i.action_id);
                // Prazo: usar due_date da AÇÃO (planning_actions)
                const prazoAcao = acao?.due_date || null;
                
                return {
                    id: i.id,
                    acao: acao?.title || 'Ação desconhecida',
                    problema: i.description || i.title || 'Sem descrição',
                    severidade: i.severity === 'CRITICA' ? 'CRÍTICO' : 'ALTO',
                    prazo: prazoAcao
                        ? new Date(prazoAcao).toLocaleDateString('pt-BR')
                        : 'Sem prazo',
                    responsavel: i.responsible_name || i.responsible_sector || 'Não informado',
                };
            })
            .slice(0, 5);

        // ── 7. Ações sem Atualização Recente ─────────────────────────────────
        // Mapa: action_id → timestamp da atualização mais recente
        const latestUpdateMap = new Map<string, number>();
        safeUpdates.forEach(u => {
            if (!u.action_id) return;
            const dates: number[] = [];
            if (u.created_at) dates.push(new Date(u.created_at).getTime());
            if (u.update_date) dates.push(new Date(u.update_date).getTime());
            
            if (dates.length === 0) return;
            const latestForThisUpdate = Math.max(...dates);

            const existing = latestUpdateMap.get(u.action_id);
            if (!existing || latestForThisUpdate > existing) {
                latestUpdateMap.set(u.action_id, latestForThisUpdate);
            }
        });

        const now = Date.now();
        const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

        const acoesSemUpdate = safeActions
            .filter(a => a.status !== 'CONCLUIDA' && a.status !== 'CANCELADA')
            .map(action => {
                const lastUpdateTs = latestUpdateMap.get(action.id) || null;
                
                // Regra: Sem nenhuma atualização em planning_action_updates (mesma regra do KPI)
                const isSemAtualizacaoRecente = !lastUpdateTs;

                if (!isSemAtualizacaoRecente) return null;

                const diasSemUpdate = lastUpdateTs 
                    ? Math.floor((now - lastUpdateTs) / (1000 * 60 * 60 * 24))
                    : 999; // Se não tem update, consideramos muito antigo

                return {
                    id: action.id,
                    acao: action.title || 'Sem título',
                    status: action.status || 'NAO_INICIADA',
                    progresso: action.progress_percent ?? 0,
                    ultimaAtualizacao: lastUpdateTs
                        ? new Date(lastUpdateTs).toLocaleDateString('pt-BR')
                        : 'Sem atualizações',
                    diasSemUpdate,
                    _sortKey: lastUpdateTs || 0, // Mais antigas primeiro (0 para sem atualizações)
                };
            })
            .filter(item => item !== null)
            .sort((a, b) => (a?._sortKey ?? 0) - (b?._sortKey ?? 0)) // Ordena pelas mais antigas/esquecidas
            .slice(0, 5)
            .map(item => {
                if (!item) return null;
                const { _sortKey, ...rest } = item;
                return rest;
            })
            .filter(item => item !== null);

        // ── 8. Ações em Risco ────────────────────────────────────────────────
        const acoesEmRisco = Array.from(actionsMap.values())
            .filter(a => a.status === 'EM_RISCO')
            .sort((a, b) => {
                // 1. CRITICO primeiro
                if (a.riskStatus === 'CRITICO' && b.riskStatus !== 'CRITICO') return -1;
                if (a.riskStatus !== 'CRITICO' && b.riskStatus === 'CRITICO') return 1;
                
                // 2. maior quantidade de problemas
                if (b.openIssuesCount !== a.openIssuesCount) {
                    return b.openIssuesCount - a.openIssuesCount;
                }
                
                // 3. menor progress_percent
                return (a.progress_percent ?? 0) - (b.progress_percent ?? 0);
            })
            .map(a => ({
                id: a.id,
                acao: a.title || 'Sem título',
                progresso: a.progress_percent ?? 0,
                problemas: a.openIssuesCount,
                statusGeral: a.riskStatus,
            }))
            .slice(0, 5);

        // ── 9. Dados para o Mapa ─────────────────────────────────────────────
        const mapaAgregado = safeActions.map(action => {
            const sec  = safeSecretariats.find(s => s.id === action.secretariat_id);
            const risk = actionsMap.get(action.id)?.riskStatus || 'OK';

            let color = '#94a3b8';
            if (risk === 'CRITICO' || action.status === 'EM_RISCO') color = '#ef4444';
            else if (action.status === 'CONCLUIDA')    color = '#10b981';
            else if (action.status === 'EM_ANDAMENTO') color = '#8b5cf6';
            else if (action.status === 'PARALISADA')   color = '#f59e0b';

            return {
                ...action,
                id: action.id,
                title: action.title || 'Sem título',
                bairro: action.neighborhood || action.address_district || action.address_neighborhood || '',
                status: action.status || 'NAO_INICIADA',
                progresso: action.progress_percent ?? 0,
                secretaria: sec?.name || 'Não informada',
                responsavel: action.responsible_name || 'Não informado',
                eixo: action.planning_axes?.name || action.axis?.name || action.axis_name || action.eixo || '',
                color,
                latitude: action.latitude ?? null,
                longitude: action.longitude ?? null,
                address_street: action.address_street || '',
                address_number: action.address_number || '',
                address_district: action.address_district || '',
                address_city: action.address_city || 'Bezerros',
                address_state: action.address_state || 'PE',
                address_zipcode: action.address_zipcode || '',
                show_on_map: action.show_on_map === true,
            };
        });

        return {
            kpis,
            execucao,
            situacaoAtual,
            distribuicaoEixos,
            problemasCriticos,
            acoesSemUpdate,
            acoesEmRisco,
            mapaAgregado,
        };
    }

    async getDashboardData(tenantId: string) {
        const raw = await this.getRawDashboardData(tenantId);
        return this.computeDashboardData(raw);
    }

    async getPlanoEstrategicoData(tenantId: string) {
        if (!tenantId) return null;

        const MODULE_ID = '2d53a6f6-5638-45bc-a87e-1ab5d88d6134';

        const [
            { data: axes, error: errAxes },
            { data: objectives, error: errObj },
            { data: actions, error: errActions },
            { data: actionObjectives, error: errActionObj },
            { data: secretariats, error: errSecs }
        ] = await Promise.all([
            supabase.from('planning_axes').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('display_order', { ascending: true }),
            supabase.from('planning_objectives').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('display_order', { ascending: true }),
            supabase.from('planning_actions').select('*').eq('tenant_id', tenantId).eq('module_id', MODULE_ID),
            supabase.from('planning_action_objectives').select('*'), // Buscando vínculos de múltiplos objetivos
            supabase.from('secretariats').select('*').eq('tenant_id', tenantId)
        ]);

        if (errAxes) { console.error('Erro axes:', errAxes); throw errAxes; }
        if (errObj) { console.error('Erro objectives:', errObj); throw errObj; }
        if (errActions) { console.error('Erro actions:', errActions); throw errActions; }
        if (errActionObj) { console.error('Erro action objectives:', errActionObj); }
        if (errSecs) { console.error('Erro secretariats:', errSecs); }

        const safeAxes = axes || [];
        const safeObjectives = objectives || [];
        const safeActions = actions || [];
        const safeActionObjectives = actionObjectives || [];
        const safeSecretariats = secretariats || [];

        // --- KPIs Gerais ---
        const totalObjetivos = safeObjectives.length;
        const totalAcoes = safeActions.length;
        
        const sumProgresso = safeActions.reduce((acc, a) => acc + (a.progress_percent || 0), 0);
        const execucaoGeral = totalAcoes > 0 ? parseFloat((sumProgresso / totalAcoes).toFixed(2)) : 0;
        
        const entregasConcluidas = safeActions.filter(a => a.status === 'CONCLUIDA').length;
        const acoesEmRisco = safeActions.filter(a => a.status === 'EM_RISCO').length;

        const kpis = {
            totalObjetivos,
            totalAcoes,
            execucaoGeral,
            entregasConcluidas,
            acoesEmRisco
        };

        // --- Compilação por Eixo ---
        const eixosCompilados = safeAxes.map(eixo => {
            const eixoObjectives = safeObjectives.filter(o => o.axis_id === eixo.id);
            
            // Para encontrar as ações do eixo, primeiro encontramos todas as ações para os objetivos deste eixo
            const eixoObjectivesIds = eixoObjectives.map(o => o.id);
            const actionIdsForEixo = safeActionObjectives
                .filter(link => eixoObjectivesIds.includes(link.objective_id))
                .map(link => link.action_id);
                
            const uniqueActionIdsForEixo = [...new Set(actionIdsForEixo)];
            const eixoActions = safeActions.filter(a => uniqueActionIdsForEixo.includes(a.id));
            
            const eSumProgresso = eixoActions.reduce((acc, a) => acc + (a.progress_percent || 0), 0);
            const eExecucao = eixoActions.length > 0 ? parseFloat((eSumProgresso / eixoActions.length).toFixed(2)) : 0;

            const objsCompilados = eixoObjectives.map(obj => {
                const actionIdsForObj = safeActionObjectives
                    .filter(link => link.objective_id === obj.id)
                    .map(link => link.action_id);
                    
                const objActions = safeActions.filter(a => actionIdsForObj.includes(a.id));
                const oSumProgresso = objActions.reduce((acc, a) => acc + (a.progress_percent || 0), 0);
                const oExecucao = objActions.length > 0 ? parseFloat((oSumProgresso / objActions.length).toFixed(2)) : 0;
                
                // Status visual do objetivo baseado nas ações
                let statusObj = 'EM_ANDAMENTO';
                if (objActions.length === 0) statusObj = 'SEM_ACAO';
                else if (objActions.every(a => a.status === 'CONCLUIDA')) statusObj = 'CONCLUIDO';
                else if (objActions.some(a => a.status === 'EM_RISCO' || a.status === 'PARALISADA')) statusObj = 'ATENCAO';

                return {
                    id: obj.id,
                    title: obj.title,
                    description: obj.description,
                    acoesVinculadas: objActions.length,
                    progresso: oExecucao,
                    status: statusObj,
                    acoes: objActions
                };
            });

            return {
                id: eixo.id,
                name: eixo.name,
                description: eixo.description || '',
                color: eixo.color || '#3b82f6',
                icon: eixo.icon || 'Target',
                objetivosVinculados: eixoObjectives.length,
                acoesVinculadas: eixoActions.length,
                progresso: eExecucao,
                objetivos: objsCompilados
            };
        });

        // --- Top 5 Compromissos Prioritários ---
        // Priorizar EM_ANDAMENTO, EM_RISCO, PARALISADA, CONCLUIDA
        const prioridadeStatus: Record<string, number> = {
            'EM_RISCO': 1,
            'PARALISADA': 2,
            'EM_ANDAMENTO': 3,
            'CONCLUIDA': 4,
            'NAO_INICIADA': 5,
            'CANCELADA': 6
        };

        const compromissosPrioritarios = [...safeActions]
            .sort((a, b) => {
                // Ordenar por prioridade de status
                const pA = prioridadeStatus[a.status] || 99;
                const pB = prioridadeStatus[b.status] || 99;
                if (pA !== pB) return pA - pB;
                // Desempate por progresso decrescente
                return (b.progress_percent || 0) - (a.progress_percent || 0);
            })
            .slice(0, 4)
            .map(a => {
                const obj = safeObjectives.find(o => o.id === a.objective_id);
                const eixo = safeAxes.find(ex => ex.id === obj?.axis_id);
                return {
                    id: a.id,
                    title: a.title,
                    status: a.status,
                    progresso: a.progress_percent || 0,
                    eixoName: eixo?.name || 'Sem eixo',
                    objetivoName: obj?.title || 'Sem objetivo'
                };
            });

        return {
            kpis,
            eixos: eixosCompilados,
            compromissos: compromissosPrioritarios,
            actions: safeActions,
            secretariats: safeSecretariats
        };
    }
}

export const planejamentoService = new PlanejamentoService();
