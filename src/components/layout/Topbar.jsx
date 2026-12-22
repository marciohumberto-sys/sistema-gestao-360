import React, { useState, useRef, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bell, User, Plus, LogOut, Building2, CheckCircle2 } from 'lucide-react';
import { brandConfig } from '../../config/brand';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { getLogoClickRedirectPath } from '../../utils/authUtils';
import { useCompras } from '../../context/ComprasContext';
import { useFarmacia } from '../../pages/farmacia/FarmaciaContext';
import FarmaciaAlertModal from '../../pages/farmacia/components/FarmaciaAlertModal';
import '../../pages/farmacia/FarmaciaModal.css';
import '../../pages/farmacia/FarmaciaPages.css';

const RECOLETA_ENABLED = import.meta.env.VITE_LAB_RECOLETA_ENABLED === 'true';

// Sino exclusivo do Laboratorio: recebe somente o total autorizado pelo banco.
const LabRecoletaBell = ({ tenantId }) => {
    const [count, setCount] = useState(null);
    const [hasError, setHasError] = useState(false);
    const [open, setOpen] = useState(false);
    const bellRef = useRef(null);
    const buttonRef = useRef(null);
    const refreshRef = useRef(null);

    useEffect(() => {
        let stopped = false;
        let inFlight = false;

        const refresh = async () => {
            if (stopped || inFlight) return;
            inFlight = true;
            try {
                const { data, error } = await supabase.rpc('rpc_lab_count_pending_recollections', {
                    p_tenant_id: tenantId
                });
                if (error) throw error;
                const nextCount = Number(data);
                if (data == null || !Number.isSafeInteger(nextCount) || nextCount < 0) {
                    throw new Error('Contagem de recoletas inválida.');
                }
                if (!stopped) {
                    setCount(nextCount);
                    setHasError(false);
                }
            } catch {
                if (!stopped) {
                    // Não informar zero ou preservar um total antigo se a consulta falhar.
                    setCount(null);
                    setHasError(true);
                }
            } finally {
                inFlight = false;
            }
        };

        refreshRef.current = refresh;
        refresh();
        const interval = setInterval(() => {
            if (!document.hidden) refresh();
        }, 60000);
        const handleVisibility = () => {
            if (!document.hidden) refresh();
        };
        document.addEventListener('visibilitychange', handleVisibility);

        return () => {
            stopped = true;
            refreshRef.current = null;
            clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, [tenantId]);

    useEffect(() => {
        if (!open) return;
        const handleOutside = (event) => {
            if (bellRef.current && !bellRef.current.contains(event.target)) setOpen(false);
        };
        const handleEscape = (event) => {
            if (event.key === 'Escape') {
                setOpen(false);
                buttonRef.current?.focus();
            }
        };
        document.addEventListener('mousedown', handleOutside);
        document.addEventListener('keydown', handleEscape);
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            document.removeEventListener('keydown', handleEscape);
        };
    }, [open]);

    const hasPending = count !== null && count > 0;
    const countLabel = hasPending
        ? `${count} ${count === 1 ? 'recoleta pendente' : 'recoletas pendentes'}`
        : 'Nenhuma recoleta pendente';

    return (
        <div ref={bellRef} style={{ position: 'relative' }}>
            <button ref={buttonRef} type="button" className="topbar-action-btn"
                aria-label={hasPending ? `Notificações: ${countLabel}` : 'Notificações de recoleta'}
                aria-expanded={open}
                aria-controls={open ? 'lab-recoleta-notification' : undefined}
                onClick={() => {
                    if (!open) refreshRef.current?.();
                    setOpen(!open);
                }}
                style={{ position: 'relative', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '40px', height: '40px', borderRadius: '50%', transition: 'all 0.2s ease' }}
                onMouseEnter={e => { e.currentTarget.style.backgroundColor = 'var(--bg)'; e.currentTarget.style.color = 'var(--color-primary)'; e.currentTarget.style.boxShadow = 'var(--shadow-sm)'; }}
                onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.boxShadow = 'none'; }}
            >
                <Bell size={20} />
                {hasPending && (
                    <span aria-hidden="true" style={{ position: 'absolute', top: 0, right: 0, minWidth: '18px', height: '18px', boxSizing: 'border-box', padding: '0 4px', borderRadius: '999px', backgroundColor: '#dc2626', color: '#fff', border: '1px solid var(--bg)', fontSize: '10px', fontWeight: 700, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {count}
                    </span>
                )}
            </button>

            {open && (
                <div id="lab-recoleta-notification" style={{ position: 'absolute', top: 'calc(100% + 12px)', right: 0, width: '250px', maxWidth: 'calc(100vw - 32px)', backgroundColor: '#fff', borderRadius: '12px', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', border: '1px solid #e2e8f0', overflow: 'hidden', zIndex: 100 }}>
                    <div role="status" aria-live="polite" style={{ padding: '16px', backgroundColor: '#f8fafc' }}>
                        <span style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Notificações</span>
                        <span style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: hasPending ? '#b45309' : '#0f172a', lineHeight: 1.4 }}>
                            {hasError ? 'Não foi possível consultar as recoletas.' : count === null ? 'Consultando recoletas...' : countLabel}
                        </span>
                        {hasPending && (
                            <span style={{ display: 'block', fontSize: '11px', color: '#64748b', lineHeight: 1.4, marginTop: '4px' }}>Existem exames aguardando nova coleta.</span>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

const Topbar = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const { authUser, logout, isSuperAdmin, accessibleModules, tenantLink, loading: authLoading } = useAuth();
    
    // Derivar nome do usuário a exibir: full_name > name > login derivado do email
    const displayName = authUser?.user_metadata?.full_name
        || authUser?.user_metadata?.name
        || (authUser?.email ? authUser.email.split('@')[0].replace('.', ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Usuário Local');
    
    const [userMenuOpen, setUserMenuOpen] = useState(false);
    const menuRef = useRef(null);

    const isFarmacia = location.pathname.startsWith('/farmacia');
    const isCompras = location.pathname.startsWith('/compras');
    const isPlanejamento = location.pathname.startsWith('/planejamento');
    const isLaboratorio = location.pathname === '/laboratorio' || location.pathname.startsWith('/laboratorio/');
    const labNotificationsEnabled = RECOLETA_ENABLED && isLaboratorio && !authLoading
        && Boolean(authUser?.id && tenantLink?.tenant_id && tenantLink?.user_id === authUser.id)
        && (isSuperAdmin || accessibleModules.includes('LABORATORIO'));

    const { 
        entidadesPermitidas, 
        entidadeAtiva, 
        podeTrocarEntidade, 
        setEntidadeAtiva, 
        loading: comprasContextLoading 
    } = useCompras();

    const {
        unidadeAtiva,
        setUnidadeAtiva,
        unidades,
        isUnitResolved,
        podeTrocarUnidade,
        isMovementInProgress
    } = useFarmacia();

    const [pendingUnit, setPendingUnit] = useState(null);
    const [unitToast, setUnitToast] = useState(null);
    const [unitAlert, setUnitAlert] = useState({ isOpen: false, title: '', message: '', type: 'error' });
    const toastTimeoutRef = useRef(null);
    
    const role = isSuperAdmin ? 'SUPERADMIN' : String(tenantLink?.profile || tenantLink?.role || 'VISUALIZADOR').trim().toUpperCase();
    const canWriteGlobal = role !== 'VISUALIZADOR';
    
    const showGlobalAddButton = (isPlanejamento || isFarmacia || isCompras) && canWriteGlobal;

    useEffect(() => {
        const handleClickOutside = (event) => {
            if (menuRef.current && !menuRef.current.contains(event.target)) {
                setUserMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        return () => {
            if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
        };
    }, []);

    useEffect(() => {
        if (!pendingUnit) return;
        const handleEsc = (e) => {
            if (e.key === 'Escape') setPendingUnit(null);
        };
        document.addEventListener('keydown', handleEsc);
        return () => document.removeEventListener('keydown', handleEsc);
    }, [pendingUnit]);

    const showUnitSuccessToast = (unitLabel) => {
        if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
        setUnitToast(`Unidade alterada com sucesso! Você está operando na ${unitLabel}.`);
        toastTimeoutRef.current = setTimeout(() => {
            setUnitToast(null);
        }, 3500);
    };

    const handleSelectFarmaciaUnit = (e) => {
        const nextUnitId = e.target.value;
        if (!nextUnitId || nextUnitId === unidadeAtiva?.id) return;

        if (isMovementInProgress) {
            setUserMenuOpen(false);
            setUnitAlert({
                isOpen: true,
                title: 'Troca indisponível',
                message: 'Conclua ou feche a movimentação em andamento antes de alterar a unidade operacional.',
                type: 'error'
            });
            return;
        }

        const targetUnit = unidades.find(u => u.id === nextUnitId);
        if (!podeTrocarUnidade || !targetUnit) {
            setUserMenuOpen(false);
            setUnitAlert({
                isOpen: true,
                title: 'Erro ao alterar unidade',
                message: 'A unidade selecionada não está autorizada para o seu perfil de acesso.',
                type: 'error'
            });
            return;
        }

        setPendingUnit(targetUnit);
        setUserMenuOpen(false);
    };

    const handleConfirmUnitChange = () => {
        if (!pendingUnit) return;
        const targetUnit = pendingUnit;

        try {
            if (isMovementInProgress) {
                throw new Error('Não é possível alterar a unidade durante uma movimentação em andamento.');
            }
            if (!podeTrocarUnidade || !unidades.some(u => u.id === targetUnit.id)) {
                throw new Error('A unidade selecionada não está autorizada para o seu usuário.');
            }

            const updated = setUnidadeAtiva(targetUnit.id);
            if (!updated) {
                throw new Error('Não foi possível atualizar a unidade operacional. Tente novamente.');
            }

            setPendingUnit(null);
            showUnitSuccessToast(targetUnit.label);
        } catch (err) {
            setPendingUnit(null);
            setUnitAlert({
                isOpen: true,
                title: 'Erro ao alterar unidade',
                message: err?.message || 'Não foi possível concluir a alteração da unidade operacional.',
                type: 'error'
            });
        }
    };

    const handleLogout = async () => {
        await logout();
        navigate('/login');
    };

    const tooltipText = isPlanejamento 
        ? "Criar nova ação" 
        : isFarmacia 
            ? "Nova Saída" 
            : "Nova Ordem de Fornecimento";

    const ariaLabelTex = tooltipText;

    const handleActionClick = () => {
        if (isPlanejamento) {
            navigate('/planejamento/acoes', { state: { openModal: 'nova-acao' } });
        } else if (isFarmacia) {
            navigate('/farmacia/saidas', { state: { openModal: 'saida' } });
        } else {
            // Gatilho global para Nova OF (Compras)
            navigate('/compras/ordens-fornecimento', { state: { openModal: 'nova-of' } });
        }
    };

    const handleLogoClick = () => {
        const redirectPath = getLogoClickRedirectPath(
            location.pathname,
            isSuperAdmin,
            accessibleModules,
            tenantLink
        );
        navigate(redirectPath);
    };

    return (
        <header className="topbar" style={{
            position: 'fixed', top: 0, left: 0, right: 0,
            height: 'var(--topbar-height)',
            backgroundColor: 'var(--bg)',
            borderBottom: '1px solid var(--border)',
            boxShadow: 'var(--shadow-sm)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '0 1.5rem', zIndex: 50,
            transition: 'background-color 0.25s ease, box-shadow 0.25s ease'
        }}>
            <div 
                className="topbar-left" 
                onClick={handleLogoClick}
                style={{ 
                    display: 'flex', 
                    alignItems: 'center', 
                    gap: '1.5rem',
                    cursor: 'pointer',
                    transition: 'opacity 0.2s ease'
                }}
                onMouseEnter={e => e.currentTarget.style.opacity = '0.85'}
                onMouseLeave={e => e.currentTarget.style.opacity = '1'}
            >
                <img src={brandConfig.logoPath} alt={`Logo da Prefeitura de ${brandConfig.cityName}`} style={{ maxHeight: '42px', objectFit: 'contain' }} />
                <h1 style={{ fontSize: '22px', margin: 0, display: 'flex', gap: '6px', alignItems: 'center', letterSpacing: '-0.02em' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>Gestão Pública</span>
                    <span style={{ fontWeight: 800, color: 'var(--color-primary)' }}>Inteligente</span>
                </h1>
            </div>

            <div className="topbar-right" style={{ display: 'flex', alignItems: 'center', gap: '1.25rem' }}>
                {showGlobalAddButton && (
                    <div style={{ position: 'relative' }} className="topbar-action-group">
                        <button aria-label={ariaLabelTex} className="topbar-global-add-btn"
                            onClick={handleActionClick}
                            style={{ backgroundColor: 'var(--color-secondary)', color: 'white', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '40px', height: '40px', borderRadius: '50%', transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)', boxShadow: 'var(--shadow-sm)' }}
                            onMouseEnter={e => { e.currentTarget.style.transform = 'scale(1.04) translateY(-1px)'; e.currentTarget.style.boxShadow = 'var(--shadow-md)'; e.currentTarget.style.filter = 'brightness(1.05)'; }}
                            onMouseLeave={e => { e.currentTarget.style.transform = 'scale(1) translateY(0)'; e.currentTarget.style.boxShadow = 'var(--shadow-sm)'; e.currentTarget.style.filter = 'brightness(1)'; }}
                        >
                            <Plus size={20} strokeWidth={2.5} />
                        </button>
                        <span className="premium-tooltip">{tooltipText}</span>
                    </div>
                )}

                {showGlobalAddButton && <div style={{ width: '1px', height: '24px', backgroundColor: 'var(--border)', margin: '0 0.25rem' }} />}

                {labNotificationsEnabled ? (
                    <LabRecoletaBell
                        key={`${authUser.id}:${tenantLink.tenant_id}:${role}`}
                        tenantId={tenantLink.tenant_id}
                    />
                ) : (
                    <button className="topbar-action-btn" aria-label="Notificações"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '40px', height: '40px', borderRadius: '50%', transition: 'all 0.2s ease' }}
                        onMouseEnter={e => { e.currentTarget.style.backgroundColor = 'var(--bg)'; e.currentTarget.style.color = 'var(--color-primary)'; e.currentTarget.style.boxShadow = 'var(--shadow-sm)'; }}
                        onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.boxShadow = 'none'; }}
                    >
                        <Bell size={20} />
                    </button>
                )}

                <div style={{ position: 'relative' }} ref={menuRef}>
                    <button aria-label="Perfil do Usuário"
                        onClick={() => setUserMenuOpen(!userMenuOpen)}
                        style={{ background: 'var(--bg)', border: '2px solid var(--border)', cursor: 'pointer', color: 'var(--color-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '40px', height: '40px', borderRadius: '50%', transition: 'all 0.2s ease', padding: 0 }}
                        onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--color-secondary)'; e.currentTarget.style.boxShadow = 'var(--shadow-sm)'; e.currentTarget.style.transform = 'scale(1.05)'; }}
                        onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border)'; e.currentTarget.style.boxShadow = 'none'; e.currentTarget.style.transform = 'scale(1)'; }}
                    >
                        <User size={20} />
                    </button>
                    
                    {userMenuOpen && (
                        <div style={{ position: 'absolute', top: 'calc(100% + 12px)', right: 0, width: '220px', backgroundColor: '#fff', borderRadius: '12px', boxShadow: '0 10px 25px rgba(0,0,0,0.1)', border: '1px solid #e2e8f0', overflow: 'hidden', zIndex: 100, display: 'flex', flexDirection: 'column' }}>
                            <div style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', backgroundColor: '#f8fafc' }}>
                                <span style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Conectado como</span>
                                <span style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#0f172a', lineHeight: 1.4 }}>{displayName}</span>
                                {authUser?.email && (
                                    <span style={{ display: 'block', fontSize: '11px', fontWeight: 400, color: '#94a3b8', lineHeight: 1.4, marginTop: '2px', wordBreak: 'break-all' }}>{authUser.email}</span>
                                )}
                            </div>
                            
                            {isFarmacia && (accessibleModules.includes('FARMACIA') || isSuperAdmin) && (
                                <div style={{ padding: '12px 16px', borderBottom: '1px solid #e2e8f0' }}>
                                    <span style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Minha unidade</span>
                                    {podeTrocarUnidade ? (
                                        <select
                                            value={unidadeAtiva?.id || ''}
                                            disabled={isMovementInProgress}
                                            title={isMovementInProgress ? 'Conclua ou feche a movimentação em andamento antes de trocar de unidade.' : 'Selecionar unidade operacional'}
                                            onChange={handleSelectFarmaciaUnit}
                                            style={{
                                                display: 'block',
                                                width: '100%',
                                                textAlign: 'left',
                                                background: 'var(--bg-muted-light)',
                                                border: '1px solid var(--border)',
                                                padding: '8px 12px',
                                                borderRadius: '6px',
                                                cursor: isMovementInProgress ? 'not-allowed' : 'pointer',
                                                opacity: isMovementInProgress ? 0.65 : 1,
                                                fontSize: '13px',
                                                fontWeight: 600,
                                                color: 'var(--color-primary)',
                                                outline: 'none',
                                                appearance: 'menulist'
                                            }}
                                        >
                                            {unidades.map(u => (
                                                <option key={u.id} value={u.id}>{u.label}</option>
                                            ))}
                                        </select>
                                    ) : (
                                        <div
                                            title={isUnitResolved && unidades.length === 1 ? 'Unidade operacional vinculada ao seu perfil de acesso.' : undefined}
                                            style={{ display: 'block', width: '100%', textAlign: 'left', background: 'var(--bg-muted-light)', border: '1px solid var(--border)', padding: '8px 12px', borderRadius: '6px', fontSize: '13px', fontWeight: 600, color: 'var(--color-primary)' }}
                                        >
                                            {!isUnitResolved ? 'Carregando...' : (unidadeAtiva?.label || 'Nenhuma unidade vinculada')}
                                        </div>
                                    )}
                                </div>
                            )}

                            {isCompras && (
                                <div style={{ padding: '12px 16px', borderBottom: '1px solid #e2e8f0' }}>
                                    <span style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Minha entidade</span>
                                    {podeTrocarEntidade ? (
                                        <select
                                            value={entidadeAtiva?.id || ''}
                                            onChange={(e) => setEntidadeAtiva(e.target.value)}
                                            style={{ display: 'block', width: '100%', textAlign: 'left', background: 'var(--bg-muted-light)', border: '1px solid var(--border)', padding: '8px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '13px', fontWeight: 600, color: 'var(--color-primary)', outline: 'none', appearance: 'menulist' }}
                                        >
                                            {entidadesPermitidas.map(ent => (
                                                <option key={ent.id} value={ent.id}>{ent.nome}</option>
                                            ))}
                                        </select>
                                    ) : (
                                        <div style={{ display: 'block', width: '100%', textAlign: 'left', background: 'var(--bg-muted-light)', border: '1px solid var(--border)', padding: '8px 12px', borderRadius: '6px', fontSize: '13px', fontWeight: 600, color: 'var(--color-primary)' }}>
                                            {comprasContextLoading ? 'Carregando...' : (entidadeAtiva?.nome || 'Nenhuma entidade vinculada')}
                                        </div>
                                    )}
                                </div>
                            )}

                            <button 
                                onClick={handleLogout}
                                style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px', background: 'transparent', border: 'none', width: '100%', textAlign: 'left', cursor: 'pointer', color: '#dc2626', fontSize: '13px', fontWeight: 600, transition: 'background-color 0.2s' }}
                                onMouseEnter={e => e.currentTarget.style.backgroundColor = '#fef2f2'}
                                onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}
                            >
                                <LogOut size={16} /> Encerrar Sessão
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {pendingUnit && (
                <div className="farmacia-modal-confirm-overlay" onClick={() => setPendingUnit(null)}>
                    <div className="farmacia-modal-confirm-card" onClick={e => e.stopPropagation()}>
                        <div className="farmacia-modal-confirm-header">
                            <div style={{ padding: '8px', borderRadius: '10px', background: 'rgba(0, 150, 125, 0.1)', color: 'var(--color-primary)', display: 'flex' }}>
                                <Building2 size={20} />
                            </div>
                            <h2 className="farmacia-modal-confirm-title" style={{ margin: 0 }}>Confirmar troca de unidade</h2>
                        </div>
                        <div className="farmacia-modal-confirm-body">
                            <p className="farmacia-modal-confirm-msg" style={{ marginBottom: '1rem' }}>
                                Deseja alterar sua unidade operacional de <strong>{unidadeAtiva?.label || '—'}</strong> para <strong>{pendingUnit.label}</strong>?
                            </p>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', padding: '0.75rem', borderRadius: '10px', background: 'var(--bg-muted-light, #f8fafc)', border: '1px solid var(--border)' }}>
                                <div>
                                    <span style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '2px' }}>Unidade atual</span>
                                    <strong style={{ fontSize: '14px', color: 'var(--text)' }}>{unidadeAtiva?.label || '—'}</strong>
                                </div>
                                <div>
                                    <span style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '2px' }}>Unidade de destino</span>
                                    <strong style={{ fontSize: '14px', color: 'var(--color-primary)' }}>{pendingUnit.label}</strong>
                                </div>
                            </div>
                        </div>
                        <div className="farmacia-modal-confirm-footer">
                            <button
                                type="button"
                                className="btn-confirm-cancel"
                                onClick={() => setPendingUnit(null)}
                            >
                                Cancelar
                            </button>
                            <button
                                type="button"
                                className="farmacia-btn-primary"
                                onClick={handleConfirmUnitChange}
                                style={{ padding: '0.6rem 1.25rem', borderRadius: '8px', fontWeight: 700 }}
                            >
                                Confirmar
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {unitToast && (
                <div className="farmacia-toast farmacia-toast-global" role="status">
                    <CheckCircle2 size={15} /> {unitToast}
                </div>
            )}

            <FarmaciaAlertModal
                isOpen={unitAlert.isOpen}
                onClose={() => setUnitAlert(prev => ({ ...prev, isOpen: false }))}
                title={unitAlert.title}
                message={unitAlert.message}
                type={unitAlert.type}
            />

        </header>
    );
};

export default Topbar;
