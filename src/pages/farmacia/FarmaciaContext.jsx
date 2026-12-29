import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { mockEstoqueItems } from '../../mocks/farmaciaMocks';
import { useAuth } from '../../context/AuthContext';
import { useTenant } from '../../context/TenantContext';
import { supabase } from '../../lib/supabase';

const FarmaciaContext = createContext(null);

/**
 * Retorna true se o usuário tiver acesso a múltiplas unidades da Farmácia.
 * Usado para decidir se o seletor de unidade deve ser exibido.
 */
export const isMultiUnitFarmacia = (isSuperAdmin, farmaciaScopes, role = null) => {
    if (isSuperAdmin) return true;
    const uniqueUnitIds = [...new Set((farmaciaScopes || []).map(s => s.unit_id).filter(Boolean))];
    if (String(role || '').trim().toUpperCase() === 'OPERADOR') {
        return uniqueUnitIds.length > 0;
    }
    return uniqueUnitIds.length > 1;
};

const buildUnitStorageKey = (tenantId, userId) =>
    tenantId && userId ? `farmacia_unidade_ativa:${tenantId}:${userId}` : null;

const FarmaciaProviderInner = ({ children }) => {
    const { authUser, tenantLink, scopes, accessibleModules, isSuperAdmin, loading: authLoading } = useAuth();
    const { tenantId } = useTenant();

    // null = não resolvido ainda; { id, label } = unidade do usuário logado
    const [unidadeAtiva, setUnidadeAtivaState] = useState(null);
    // Lista de unidades disponíveis para o usuário (1 item para escopo fixo, N para multiunidade)
    const [unidades, setUnidades] = useState([]);
    // true quando a resolução terminou (com ou sem resultado)
    const [isUnitResolved, setIsUnitResolved] = useState(false);

    const [openModal, setOpenModal] = useState(null);
    const [isSubmittingMovement, setIsSubmittingMovement] = useState(false);
    const [dataRefreshKey, setDataRefreshKey] = useState(0);
    const triggerDataRefresh = () => setDataRefreshKey(prev => prev + 1);

    const effectiveTenantId = tenantLink?.tenant_id || tenantId || null;
    const isMovementInProgress = Boolean(openModal) || isSubmittingMovement;

    const role = isSuperAdmin
        ? 'SUPERADMIN'
        : String(tenantLink?.profile || tenantLink?.role || 'VISUALIZADOR').trim().toUpperCase();
    const isOperador = !isSuperAdmin && role === 'OPERADOR';

    const farmaciaScopes = (scopes || []).filter(s =>
        s.module_key?.toLowerCase() === 'farmacia' && s.unit_id
    );
    const podeTrocarUnidade =
        isUnitResolved &&
        isMultiUnitFarmacia(isSuperAdmin, farmaciaScopes, role) &&
        unidades.length > 1;

    // Refs para leitura síncrona consistente durante trocas e atualizações de sessão
    const unidadeAtivaRef = useRef(null);
    const unidadesRef = useRef([]);
    const isMovementInProgressRef = useRef(false);
    const podeTrocarUnidadeRef = useRef(false);
    const storageKeyRef = useRef(null);
    const lastOperadorStorageKeyRef = useRef(null);
    const activeOwnerKeyRef = useRef(null);

    unidadeAtivaRef.current = unidadeAtiva;
    unidadesRef.current = unidades;
    isMovementInProgressRef.current = isMovementInProgress;
    podeTrocarUnidadeRef.current = podeTrocarUnidade;
    storageKeyRef.current = buildUnitStorageKey(effectiveTenantId, authUser?.id);
    if (isOperador && storageKeyRef.current) {
        lastOperadorStorageKeyRef.current = storageKeyRef.current;
    }

    // Cópia mutável do estoque para feedback visual em tempo real (mock only)
    const [estoqueLocal, setEstoqueLocal] = useState(
        () => mockEstoqueItems.map(i => ({ ...i, estoquePorUnidade: { ...(i.estoquePorUnidade || {}) } }))
    );

    // Estado global de entradas (histórico)
    const [entradasLocal, setEntradasLocal] = useState([]);
    const [lastAddedId, setLastAddedId] = useState(null);

    const setUnidadeAtiva = useCallback((targetUnit) => {
        if (isMovementInProgressRef.current) {
            console.warn('[Farmácia] Troca de unidade bloqueada: há uma movimentação em andamento.');
            return false;
        }

        if (!podeTrocarUnidadeRef.current) {
            console.warn('[Farmácia] Troca de unidade bloqueada: usuário sem permissão multiunidade.');
            return false;
        }

        const targetId = typeof targetUnit === 'string' ? targetUnit : targetUnit?.id;
        if (!targetId) return false;

        const validUnit = unidadesRef.current.find(u => u.id === targetId);
        if (!validUnit) {
            console.warn('[Farmácia] Tentativa de selecionar unidade não autorizada ignorada.');
            return false;
        }

        setUnidadeAtivaState(validUnit);
        unidadeAtivaRef.current = validUnit;

        if (storageKeyRef.current) {
            try {
                sessionStorage.setItem(storageKeyRef.current, validUnit.id);
            } catch (_) {}
        }

        return true;
    }, []);

    // =====================================================================
    // Resolução da unidade ativa a partir do scope real do usuário logado
    // =====================================================================
    useEffect(() => {
        if (authLoading || scopes === undefined) return;

        let cancelled = false;

        const resolveUnit = async () => {
            if (!authUser) {
                if (lastOperadorStorageKeyRef.current) {
                    try { sessionStorage.removeItem(lastOperadorStorageKeyRef.current); } catch (_) {}
                    lastOperadorStorageKeyRef.current = null;
                }
                activeOwnerKeyRef.current = null;
                unidadeAtivaRef.current = null;
                setUnidades([]);
                setUnidadeAtivaState(null);
                setIsUnitResolved(false);
                return;
            }

            if (tenantLink && tenantId && tenantLink.tenant_id !== tenantId) {
                console.warn('[Farmácia] Divergência de tenant detectada.');
                setUnidades([]);
                setUnidadeAtivaState(null);
                setIsUnitResolved(true);
                return;
            }

            const scopedFarmacia = (scopes || []).filter(s =>
                s.module_key?.toLowerCase() === 'farmacia' && s.unit_id
            );
            const hasFarmaciaAccess =
                isSuperAdmin ||
                (accessibleModules || []).includes('FARMACIA') ||
                scopedFarmacia.length > 0;

            if (!hasFarmaciaAccess) {
                setUnidades([]);
                setUnidadeAtivaState(null);
                setIsUnitResolved(true);
                return;
            }

            const storageKey = buildUnitStorageKey(effectiveTenantId, authUser.id);
            const currentOwnerKey = `${effectiveTenantId || 'no-tenant'}:${authUser.id}`;
            const isSameOwner = activeOwnerKeyRef.current === currentOwnerKey;
            activeOwnerKeyRef.current = currentOwnerKey;

            const selectPreservedOrDefaultUnit = (unidadesDisponiveis, defaultUnitId = null) => {
                if (unidadesDisponiveis.length === 0) return null;
                if (unidadesDisponiveis.length === 1) return unidadesDisponiveis[0];

                const currentId = isSameOwner ? (unidadeAtivaRef.current?.id || null) : null;
                if (currentId) {
                    const currentMatch = unidadesDisponiveis.find(u => u.id === currentId);
                    if (currentMatch) return currentMatch;
                }

                if (storageKey) {
                    try {
                        const savedId = sessionStorage.getItem(storageKey);
                        if (savedId) {
                            const savedMatch = unidadesDisponiveis.find(u => u.id === savedId);
                            if (savedMatch) return savedMatch;
                        }
                    } catch (_) {}
                }

                if (defaultUnitId) {
                    const defaultMatch = unidadesDisponiveis.find(u => u.id === defaultUnitId);
                    if (defaultMatch) return defaultMatch;
                }

                return unidadesDisponiveis[0];
            };

            try {
                if (isSuperAdmin) {
                    let allowedSecIds = null;
                    if (effectiveTenantId) {
                        const { data: secRows } = await supabase
                            .from('secretariats')
                            .select('id')
                            .eq('tenant_id', effectiveTenantId);
                        if (secRows && secRows.length > 0) {
                            allowedSecIds = new Set(secRows.map(s => s.id));
                        }
                    }

                    const { data: allUnits, error: allUnitsError } = await supabase
                        .from('units')
                        .select('id, name, secretariat_id')
                        .order('name');

                    if (allUnitsError) throw allUnitsError;
                    if (cancelled) return;

                    const filteredUnits = allowedSecIds
                        ? (allUnits || []).filter(u => !u.secretariat_id || allowedSecIds.has(u.secretariat_id))
                        : (allUnits || []);

                    const unidadesDisponiveis = filteredUnits.map(u => ({
                        id: u.id,
                        label: u.name
                    }));

                    const chosenUnit = selectPreservedOrDefaultUnit(unidadesDisponiveis);
                    setUnidades(unidadesDisponiveis);
                    setUnidadeAtivaState(chosenUnit);
                    if (storageKey) {
                        try {
                            if (chosenUnit?.id) sessionStorage.setItem(storageKey, chosenUnit.id);
                            else sessionStorage.removeItem(storageKey);
                        } catch (_) {}
                    }
                    return;
                }

                if (scopedFarmacia.length === 0) {
                    console.warn('[Farmácia] Usuário sem unit_id no escopo de Farmácia.');
                    setUnidadeAtivaState(null);
                    setUnidades([]);
                    if (storageKey) {
                        try { sessionStorage.removeItem(storageKey); } catch (_) {}
                    }
                    return;
                }

                const unitIds = [...new Set(scopedFarmacia.map(s => s.unit_id))];
                const primaryScope =
                    scopedFarmacia.find(s => s.is_primary_secretariat === true) || scopedFarmacia[0];
                const defaultUnitId = isOperador ? (primaryScope?.unit_id || null) : null;

                let unitRows = null;
                let unitError = null;

                if (isOperador) {
                    let allowedSecIds = [...new Set(scopedFarmacia.map(s => s.secretariat_id).filter(Boolean))];
                    if (allowedSecIds.length === 0 && effectiveTenantId) {
                        const { data: secRows } = await supabase
                            .from('secretariats')
                            .select('id')
                            .eq('tenant_id', effectiveTenantId);
                        if (secRows && secRows.length > 0) {
                            allowedSecIds = secRows.map(s => s.id);
                        }
                    }

                    let unitsQuery = supabase
                        .from('units')
                        .select('id, name, secretariat_id')
                        .order('name');

                    if (allowedSecIds.length > 0) {
                        unitsQuery = unitsQuery.in('secretariat_id', allowedSecIds);
                    } else if (effectiveTenantId) {
                        unitsQuery = unitsQuery.eq('tenant_id', effectiveTenantId);
                    }

                    const { data: opUnits, error: opUnitsError } = await unitsQuery;
                    unitError = opUnitsError;
                    unitRows = (opUnits || []).filter(u =>
                        unitIds.includes(u.id) || ['UPA', 'UMSJ'].includes(String(u.name || '').trim().toUpperCase())
                    );
                } else {
                    const res = await supabase
                        .from('units')
                        .select('id, name')
                        .in('id', unitIds)
                        .order('name');
                    unitRows = res.data;
                    unitError = res.error;
                }

                if (unitError) throw unitError;
                if (cancelled) return;

                const unidadesDisponiveis = (unitRows || []).map(u => ({
                    id: u.id,
                    label: u.name
                }));

                setUnidades(unidadesDisponiveis);

                if (unidadesDisponiveis.length === 0) {
                    console.warn('[Farmácia] unit_id do scope não encontrado na tabela units.');
                    setUnidadeAtivaState(null);
                    if (storageKey) {
                        try { sessionStorage.removeItem(storageKey); } catch (_) {}
                    }
                } else {
                    const chosenUnit = selectPreservedOrDefaultUnit(unidadesDisponiveis, defaultUnitId);
                    setUnidadeAtivaState(chosenUnit);
                    if (storageKey && chosenUnit?.id) {
                        try { sessionStorage.setItem(storageKey, chosenUnit.id); } catch (_) {}
                    }
                }
            } catch (e) {
                if (!cancelled) {
                    console.error('[Farmácia] Falha ao resolver unidade ativa:', e);
                    setUnidadeAtivaState(null);
                }
            } finally {
                if (!cancelled) {
                    setIsUnitResolved(true);
                }
            }
        };

        resolveUnit();

        return () => {
            cancelled = true;
        };
    }, [authLoading, authUser, tenantLink, tenantId, effectiveTenantId, scopes, accessibleModules, isSuperAdmin, isOperador]);

    const registrarEntrada = (novaEntrada) => {
        const id = Date.now();
        const entradaComId = { ...novaEntrada, id };
        setEntradasLocal(prev => [entradaComId, ...prev]);
        setLastAddedId(id);
        
        if (novaEntrada.codigo) {
            atualizarEstoque(novaEntrada.codigo, novaEntrada.quantidade, novaEntrada.unidadeId);
        }

        setTimeout(() => setLastAddedId(null), 3000);
        return id;
    };

    const atualizarEstoque = (codigo, delta, unidadeId) => {
        // unidadeId aqui é o label/id do mock (uso interno apenas para feedback visual)
        const uid = unidadeId || 'upa';
        setEstoqueLocal(prev => prev.map(item => {
            if (item.codigo !== codigo) return item;
            const atualUnidade = item.estoquePorUnidade?.[uid] ?? 0;
            return {
                ...item,
                estoqueAtual: Math.max(0, item.estoqueAtual + delta),
                estoquePorUnidade: { ...item.estoquePorUnidade, [uid]: Math.max(0, atualUnidade + delta) },
            };
        }));
    };

    return (
        <FarmaciaContext.Provider value={{
            unidadeAtiva,
            setUnidadeAtiva,
            unidades,
            isUnitResolved,
            podeTrocarUnidade,
            isMovementInProgress,
            setIsSubmittingMovement,
            openModal, setOpenModal,
            dataRefreshKey, triggerDataRefresh,
            estoqueLocal, atualizarEstoque,
            entradasLocal, setEntradasLocal, registrarEntrada, lastAddedId
        }}>
            {children}
        </FarmaciaContext.Provider>
    );
};

export const FarmaciaProvider = ({ children }) => {
    const parentContext = useContext(FarmaciaContext);
    if (parentContext) return children;
    return <FarmaciaProviderInner>{children}</FarmaciaProviderInner>;
};

export const useFarmacia = () => {
    const ctx = useContext(FarmaciaContext);
    if (!ctx) throw new Error('useFarmacia deve ser usado dentro de FarmaciaProvider');
    return ctx;
};
