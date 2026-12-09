import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Search, FileText, TrendingUp, Eye, FileCheck, AlertCircle, PlayCircle, XCircle, MoreVertical, Plus, Trash2, ArrowUpDown, ChevronUp, ChevronDown } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { ofsService } from '../services/api/ofs.service';
import { contractsService } from '../services/api/contracts.service';
import { secretariatsService } from '../services/api/secretariats.service';
import { useTenant } from '../context/TenantContext';
import { useAuth } from '../context/AuthContext';
import { useCompras } from '../context/ComprasContext';
import { supabase } from '../lib/supabase';
import { formatLocalDate } from '../utils/dateUtils';
import NovaOfModal from './components/NovaOfModal';
import AjustarDataReferenciaModal from './components/AjustarDataReferenciaModal';
import { canWriteCompras } from '../utils/comprasAcl';
import './Contratos.css';
import './OrdensFornecimento.css';

const OrdensFornecimento = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { tenantId } = useTenant();
    const { authUser: user, tenantLink, isSuperAdmin } = useAuth();
    
    const {
        entidadeAtiva,
        entidadeAtivaId,
        loading: comprasContextLoading
    } = useCompras();

    const isAdministracao = entidadeAtiva?.codigo === 'ADMINISTRACAO';

    const role = isSuperAdmin ? 'SUPERADMIN' : (tenantLink?.role || 'VISUALIZADOR');
    const canWrite = canWriteCompras(role);
    const isGestor = ['SUPERADMIN', 'ADMIN', 'GESTOR'].includes(role);

    const getStatusLabel = (status) => {
        switch(status) {
            case 'DRAFT': return 'Rascunho';
            case 'ISSUED': return 'Emitida';
            case 'RECTIFIED': return 'Retificada';
            case 'CANCELLED':
            case 'CANCELED': return 'Cancelada';
            default: return status;
        }
    };

    // 1. Data State
    const [ofs, setOfs] = useState([]);
    const [contracts, setContracts] = useState([]);
    const [secretariats, setSecretariats] = useState([]);
    const [isLoading, setIsLoading] = useState(true);

    // 2. Filter States
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [contractFilter, setContractFilter] = useState('ALL');
    const [secretariaFilter, setSecretariaFilter] = useState('ALL');

    // Sort State
    const [sortConfig, setSortConfig] = useState({ key: null, direction: 'ascending' });

    // 3. Modals & Actions State
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [feedback, setFeedback] = useState(null);
    const [openActionMenuId, setOpenActionMenuId] = useState(null);
    const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
    const [isNovaOfModalOpen, setIsNovaOfModalOpen] = useState(false);
    const [ofToDelete, setOfToDelete] = useState(null); // id of OF to delete
    
    // Retification State
    const [isRetificationModalOpen, setIsRetificationModalOpen] = useState(false);
    const [ofToRectify, setOfToRectify] = useState(null);
    const [retificationReason, setRetificationReason] = useState('');

    // Cancel State
    const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
    const [ofToCancel, setOfToCancel] = useState(null);
    const [cancelReason, setCancelReason] = useState('');

    // Ajustar Data/Referência State
    const [isAdjustDateModalOpen, setIsAdjustDateModalOpen] = useState(false);
    const [ofToAdjustDate, setOfToAdjustDate] = useState(null);

    // Listen to route state to open modal automatically
    useEffect(() => {
        if (location.state?.openModal === 'nova-of') {
            if ((isAdministracao || (!isAdministracao && entidadeAtivaId)) && comprasContextLoading === false && entidadeAtivaId) {
                setIsNovaOfModalOpen(true);
            }
            // Clear state so it doesn't reopen on refresh/navigation back
            window.history.replaceState({}, document.title);
        }
    }, [location.state, isAdministracao, comprasContextLoading, entidadeAtivaId]);

    // Click outside handler for dropdown
    useEffect(() => {
        const handleClickOutside = (e) => {
            if (!e.target.closest('.action-menu-container')) {
                setOpenActionMenuId(null);
            }
        };
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, []);

    const loadData = async () => {
        if (!tenantId || comprasContextLoading || !entidadeAtivaId) {
            setOfs([]);
            setContracts([]);
            return;
        }
        try {
            setIsLoading(true);
            const [ofsData, contData, secData] = await Promise.all([
                ofsService.list(tenantId, entidadeAtivaId),
                contractsService.list(tenantId, entidadeAtivaId),
                secretariatsService.listSecretariats(tenantId)
            ]);
            setOfs(ofsData);
            setContracts(contData);
            setSecretariats(secData);
        } catch (error) {
            console.error("Erro ao carregar dados de OFs:", error);
            setFeedback({ type: 'error', message: 'Erro ao carregar dados remotos.' });
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        let isMounted = true;
        setOfs([]);
        setContracts([]);
        setContractFilter('ALL');
        if (isMounted) loadData();
        return () => { isMounted = false; };
    }, [tenantId, entidadeAtivaId, comprasContextLoading]);

    const formatCurrency = (value) => {
        return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value || 0);
    };

    const handleSort = (key) => {
        let direction = 'ascending';
        let newKey = key;
        if (sortConfig.key === key) {
            if (sortConfig.direction === 'ascending') {
                direction = 'descending';
            } else {
                newKey = null; // Reseta na terceira alternância
            }
        }
        setSortConfig({ key: newKey, direction });
    };

    const renderSortIcon = (key) => {
        if (sortConfig.key !== key) {
            return <ArrowUpDown size={14} style={{ marginLeft: '4px', opacity: 0.4 }} />;
        }
        if (sortConfig.direction === 'ascending') {
            return <ChevronUp size={14} style={{ marginLeft: '4px', color: 'var(--color-primary)' }} />;
        }
        return <ChevronDown size={14} style={{ marginLeft: '4px', color: 'var(--color-primary)' }} />;
    };

    // Filter Engine
    const filteredOfs = useMemo(() => {
        return ofs.filter(o => {
            if (searchQuery) {
                const query = searchQuery.toLowerCase();
                const matchesNumber = o.number?.toLowerCase().includes(query);
                const matchesContract = o.contract?.number?.toLowerCase().includes(query) || o.contract?.title?.toLowerCase().includes(query);
                if (!matchesNumber && !matchesContract) return false;
            }
            if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
            if (contractFilter !== 'ALL' && o.contract_id !== contractFilter) return false;
            if (secretariaFilter !== 'ALL' && o.secretariat_id !== secretariaFilter) return false;
            return true;
        });
    }, [ofs, searchQuery, statusFilter, contractFilter, secretariaFilter]);

    // Sort Engine
    const sortedOfs = useMemo(() => {
        if (!sortConfig.key) return filteredOfs;

        return [...filteredOfs].sort((a, b) => {
            const key = sortConfig.key;

            // Determinar se o registro possui valores vazios para a chave em questão para sempre jogá-los no final
            let rawA, rawB;
            if (key === 'contract') {
                rawA = a.contract?.number || a.contract?.title;
                rawB = b.contract?.number || b.contract?.title;
            } else if (key === 'secretariat') {
                rawA = a.secretariat?.name;
                rawB = b.secretariat?.name;
            } else {
                rawA = a[key];
            }

            const isEmptyA = rawA === undefined || rawA === null || rawA === '';
            const isEmptyB = rawB === undefined || rawB === null || rawB === '';

            if (isEmptyA && isEmptyB) return 0;
            if (isEmptyA) return 1; // joga 'a' para baixo
            if (isEmptyB) return -1; // joga 'b' para baixo

            let comparison = 0;
            switch (key) {
                case 'number':
                    comparison = (a.number || '').localeCompare(b.number || '', undefined, { numeric: true, sensitivity: 'base' });
                    break;
                case 'contract': {
                    const contractNumA = a.contract?.number || '';
                    const contractNumB = b.contract?.number || '';
                    comparison = contractNumA.localeCompare(contractNumB, undefined, { numeric: true, sensitivity: 'base' });
                    if (comparison === 0) {
                        const titleA = a.contract?.title || '';
                        const titleB = b.contract?.title || '';
                        comparison = titleA.localeCompare(titleB);
                    }
                    break;
                }
                case 'secretariat':
                    comparison = (a.secretariat?.name || '').localeCompare(b.secretariat?.name || '');
                    break;
                case 'total_amount':
                    comparison = (Number(a.total_amount) || 0) - (Number(b.total_amount) || 0);
                    break;
                case 'status':
                    comparison = (getStatusLabel(a.status) || '').localeCompare(getStatusLabel(b.status) || '');
                    break;
                case 'issue_date':
                    comparison = (a.issue_date || '').localeCompare(b.issue_date || '');
                    break;
                default:
                    comparison = 0;
            }

            return sortConfig.direction === 'ascending' ? comparison : -comparison;
        });
    }, [filteredOfs, sortConfig]);

    // Summary Calculations
    const totalOfs = filteredOfs.length;
    const ofsDraft = filteredOfs.filter(o => o.status === 'DRAFT').length;
    const ofsIssued = filteredOfs.filter(o => o.status === 'ISSUED').length;
    const valorTotalOfs = filteredOfs.reduce((acc, o) => acc + (Number(o.total_amount) || 0), 0);
    
    // Actions
    const handleIssueOf = async (ofId) => {
        const canWriteSaude = !isAdministracao && canWrite && !!entidadeAtivaId;
        if (!canWrite && !canWriteSaude) return;
        try {
            setIsSubmitting(true);
            await ofsService.issueOf(ofId, tenantId, undefined, isAdministracao ? undefined : entidadeAtivaId, user?.id);
            setFeedback({ type: 'success', message: 'OF emitida com sucesso!' });
            setTimeout(() => setFeedback(null), 3000);
            await loadData();
        } catch (error) {
            console.error("Erro ao emitir OF:", error);
            setFeedback({ type: 'error', message: error.message || 'Erro ao emitir a OF.' });
            setTimeout(() => setFeedback(null), 4000);
        } finally {
            setIsSubmitting(false);
            setOpenActionMenuId(null);
        }
    };

    const handleCancelOfClick = (of) => {
        if (!canWrite || !isAdministracao) return;
        setOfToCancel(of);
        setCancelReason('');
        setIsCancelModalOpen(true);
        setOpenActionMenuId(null);
    };

    const confirmCancelOf = async () => {
        if (!ofToCancel) return;
        if (!cancelReason.trim()) {
            setFeedback({ type: 'error', message: 'A justificativa de cancelamento é obrigatória.' });
            return;
        }

        const userId = user?.id;

        if (!ofToCancel.id || !tenantId || !userId) {
            setFeedback({ type: 'error', message: 'Erro de sessão: IDs necessários não encontrados.' });
            return;
        }

        try {
            setIsSubmitting(true);
            
            // [TODO] Enviar 'cancelReason' (justificativa) para a RPC no futuro quando o banco suportar.
            // Atualmente, a RPC cancel_of aceita apenas p_of_id, p_tenant_id e p_updated_by.
            const { error: rpcError } = await supabase.rpc('cancel_of', {
                p_of_id: ofToCancel.id,
                p_tenant_id: tenantId,
                p_updated_by: userId,
            });

            if (rpcError) throw rpcError;

            setFeedback({ type: 'success', message: 'OF cancelada com sucesso.' });
            setIsCancelModalOpen(false);
            setOfToCancel(null);
            setTimeout(() => setFeedback(null), 3000);
            await loadData();
        } catch (error) {
            console.error("Erro ao cancelar OF:", error);
            let errorMsg = 'Erro ao cancelar a OF.';
            if (error.message) errorMsg += ` ${error.message}`;
            if (error.details) errorMsg += ` Detalhes: ${error.details}`;
            if (error.hint) errorMsg += ` Dica: ${error.hint}`;
            if (error.code) errorMsg += ` (Código: ${error.code})`;
            
            setFeedback({ type: 'error', message: errorMsg });
            setTimeout(() => setFeedback(null), 8000);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleRectifyOfClick = (of) => {
        if (!canWrite || !isAdministracao) return;
        setOfToRectify(of);
        setRetificationReason('');
        setIsRetificationModalOpen(true);
        setOpenActionMenuId(null);
    };

    const confirmRectifyOf = async () => {
        if (!ofToRectify) return;
        if (!retificationReason.trim()) {
            setFeedback({ type: 'error', message: 'O motivo da retificação é obrigatório.' });
            return;
        }

        const { data: { user: authUser } } = await supabase.auth.getUser();
        const userId = authUser?.id;

        if (!tenantId || !userId) {
            setFeedback({ type: 'error', message: 'Erro de sessão: IDs necessários não encontrados.' });
            return;
        }

        try {
            setIsSubmitting(true);
            const newOfId = await ofsService.rectifyOf(ofToRectify.id, retificationReason.trim(), userId);
            
            setFeedback({ type: 'success', message: 'OF retificada com sucesso!' });
            setIsRetificationModalOpen(false);
            setOfToRectify(null);
            
            // Redirect to the new OF
            setTimeout(() => {
                navigate(`/compras/ordens-fornecimento/${newOfId}`);
            }, 1500);
        } catch (error) {
            console.error('Erro ao retificar OF:', error);
            setFeedback({ type: 'error', message: error.message || 'Erro ao retificar a OF.' });
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDeleteOf = async (ofId) => {
        const canWriteSaude = !isAdministracao && canWrite && !!entidadeAtivaId;
        if (!canWrite && !canWriteSaude) return;
        setOpenActionMenuId(null);
        setOfToDelete(ofId);
    };

    const confirmDeleteOf = async () => {
        if (!ofToDelete) return;
        try {
            setIsSubmitting(true);
            await ofsService.deleteOf(ofToDelete, tenantId);
            setOfToDelete(null);
            setFeedback({ type: 'success', message: 'Rascunho de OF excluído com sucesso!' });
            setTimeout(() => setFeedback(null), 3000);
            await loadData();
        } catch (error) {
            console.error('Erro ao excluir OF:', error);
            setOfToDelete(null);
            setFeedback({ type: 'error', message: error.message || 'Erro ao excluir o rascunho.' });
        } finally {
            setIsSubmitting(false);
        }
    };



    return (
        <div className="ct-container" style={{ gap: '1rem' }}>
            {/* Header */}
            <header className="ct-header">
                <div>
                    <h1 className="ct-title">Ordens de Fornecimento</h1>
                    <p className="ct-subtitle">Gestão e acompanhamento das OFs geradas</p>
                </div>
                {canWrite && (
                    <button 
                        className="btn-primary" 
                        onClick={() => setIsNovaOfModalOpen(true)}
                        disabled={!isAdministracao && (!entidadeAtivaId || comprasContextLoading)}
                        title={!isAdministracao && (!entidadeAtivaId || comprasContextLoading) ? "Carregando contexto da entidade..." : ""}
                    >
                        <Plus size={20} /> Nova OF
                    </button>
                )}
            </header>

            {/* Summary Cards */}
            <div className="summary-cards-grid">
                <div className="summary-card">
                    <div className="summary-card-icon blue">
                        <FileText size={24} />
                    </div>
                    <div className="summary-card-content">
                        <div className="summary-card-title">Total de OFs</div>
                        <div className="summary-card-value">{totalOfs}</div>
                    </div>
                </div>

                <div className="summary-card">
                    <div className="summary-card-icon amber">
                        <AlertCircle size={24} />
                    </div>
                    <div className="summary-card-content">
                        <div className="summary-card-title">OFs em Rascunho</div>
                        <div className="summary-card-value" style={ofsDraft > 0 ? { color: '#d97706' } : {}}>
                            {ofsDraft}
                        </div>
                    </div>
                </div>

                <div className="summary-card">
                    <div className="summary-card-icon green">
                        <FileCheck size={24} />
                    </div>
                    <div className="summary-card-content">
                        <div className="summary-card-title">OFs Emitidas</div>
                        <div className="summary-card-value" style={{ color: '#0f8b4d' }}>
                            {ofsIssued}
                        </div>
                    </div>
                </div>

                <div className="summary-card">
                    <div className="summary-card-icon purple">
                        <TrendingUp size={24} />
                    </div>
                    <div className="summary-card-content">
                        <div className="summary-card-title">Volume Total OFs</div>
                        <div className="summary-card-value">{formatCurrency(valorTotalOfs)}</div>
                    </div>
                </div>
            </div>

            {/* Feedback Message */}
            {feedback && (
                <div style={{
                    position: 'fixed',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    padding: '20px 32px',
                    borderRadius: '12px',
                    background: feedback.type === 'success' ? '#0b7035' : '#7f1d1d',
                    color: 'white',
                    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                    zIndex: 9999,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '16px',
                    fontWeight: 500,
                    fontSize: '1.125rem'
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        {feedback.type === 'success' ? <FileCheck size={24} /> : <AlertCircle size={24} />}
                        {feedback.message}
                    </div>
                    {feedback.type === 'error' && (
                        <button 
                            onClick={() => setFeedback(null)} 
                            style={{ 
                                background: 'transparent', 
                                border: 'none', 
                                color: 'rgba(255,255,255,0.8)', 
                                cursor: 'pointer',
                                padding: '4px',
                                marginLeft: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                borderRadius: '4px'
                            }}
                            onMouseOver={(e) => e.currentTarget.style.color = 'white'}
                            onMouseOut={(e) => e.currentTarget.style.color = 'rgba(255,255,255,0.8)'}
                            title="Fechar"
                        >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                        </button>
                    )}
                </div>
            )}

            <div className="main-content-card" style={{ padding: '1rem 1.5rem' }}>
                {/* Filters Bar */}
                <section className="filters-toolbar empenhos-compact-filters" style={{ paddingBottom: '0.75rem', marginBottom: '0', gap: '0.75rem', borderBottom: 'none' }}>
                    <div className="filters-row">
                        <div className="filter-search">
                            <Search size={16} />
                            <input
                                type="text"
                                placeholder="Buscar por número da OF ou contrato..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                            />
                        </div>
                        
                        <select className="filter-select" value={contractFilter} onChange={(e) => setContractFilter(e.target.value)}>
                            <option value="ALL">Todos os Contratos</option>
                            {contracts.map(c => (
                                <option key={c.id} value={c.id}>{c.number} - {c.title}</option>
                            ))}
                        </select>

                        <select className="filter-select" value={secretariaFilter} onChange={(e) => setSecretariaFilter(e.target.value)}>
                            <option value="ALL">Todas as Secretarias</option>
                            {secretariats.map(s => (
                                <option key={s.id} value={s.id}>{s.name}</option>
                            ))}
                        </select>

                        <select className="filter-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                            <option value="ALL">Status</option>
                            <option value="DRAFT">Rascunho</option>
                            <option value="ISSUED">Emitida</option>
                            <option value="CANCELLED">Cancelada</option>
                        </select>
                    </div>
                </section>

                {/* Data Table */}
                <section className="table-section">
                    <div className="data-table-wrapper">
                        <table className="data-table ofs-table" style={{ width: '100%', minWidth: '100%', tableLayout: 'fixed' }}>
                            <colgroup>
                                <col style={{ width: '200px', minWidth: '200px' }} />
                                <col />
                                <col />
                                <col style={{ width: '140px' }} />
                                <col style={{ width: '130px' }} />
                                <col style={{ width: '130px' }} />
                                <col style={{ width: '60px' }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th className="sortable-header" style={{ width: '200px', minWidth: '200px' }} onClick={() => handleSort('number')}>
                                        <div className="sortable-header-content">
                                            Nº da OF {renderSortIcon('number')}
                                        </div>
                                    </th>
                                    <th className="sortable-header" onClick={() => handleSort('contract')}>
                                        <div className="sortable-header-content">
                                            Contrato {renderSortIcon('contract')}
                                        </div>
                                    </th>
                                    <th className="sortable-header" onClick={() => handleSort('secretariat')}>
                                        <div className="sortable-header-content">
                                            Secretaria {renderSortIcon('secretariat')}
                                        </div>
                                    </th>
                                    <th className="sortable-header" style={{ width: '140px' }} onClick={() => handleSort('total_amount')}>
                                        <div className="sortable-header-content">
                                            Valor Total {renderSortIcon('total_amount')}
                                        </div>
                                    </th>
                                    <th className="sortable-header" style={{ width: '130px' }} onClick={() => handleSort('status')}>
                                        <div className="sortable-header-content">
                                            Status {renderSortIcon('status')}
                                        </div>
                                    </th>
                                    <th className="sortable-header" style={{ width: '130px' }} onClick={() => handleSort('issue_date')}>
                                        <div className="sortable-header-content">
                                            Data Emissão {renderSortIcon('issue_date')}
                                        </div>
                                    </th>
                                    <th style={{ width: '60px', textAlign: 'center' }}>Ações</th>
                                </tr>
                            </thead>
                            <tbody>
                                {isLoading ? (
                                    <tr>
                                        <td colSpan="7" className="loading-state">
                                            <div className="loading-state-content">
                                                <TrendingUp size={48} className="animate-pulse" />
                                                <h3>Buscando Ordens de Fornecimento...</h3>
                                            </div>
                                        </td>
                                    </tr>
                                ) : sortedOfs.length === 0 ? (
                                    <tr>
                                        <td colSpan="7" className="empty-state">
                                            <div className="empty-state-content">
                                                <FileText size={48} />
                                                <h3>Nenhuma OF encontrada</h3>
                                                <p>Ajuste os filtros ou verifique a conexão.</p>
                                                {(searchQuery || statusFilter !== 'ALL' || contractFilter !== 'ALL' || secretariaFilter !== 'ALL') && (
                                                    <button
                                                        className="clear-filters-btn"
                                                        onClick={() => {
                                                            setSearchQuery('');
                                                            setStatusFilter('ALL');
                                                            setContractFilter('ALL');
                                                            setSecretariaFilter('ALL');
                                                        }}
                                                    >
                                                        Limpar busca
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ) : (
                                    sortedOfs.map(of => {
                                        let cleanNumber = of.number || '-';
                                        let versionStr = null;
                                        
                                        // Apenas remove o sufixo se for uma versão oficial atestada pelo banco
                                        if (of.original_of_id || of.version > 1) {
                                            const match = cleanNumber.match(/^(.*?)[- ]?([RV]\d+)$/i);
                                            if (match) {
                                                cleanNumber = match[1];
                                                versionStr = match[2].toUpperCase();
                                            } else if (of.version > 1) {
                                                versionStr = `V${of.version}`;
                                            }
                                        }

                                        return (
                                        <tr key={of.id} className="clickable-row">
                                            <td style={{ width: '200px', minWidth: '200px' }} onClick={() => navigate(`/compras/ordens-fornecimento/${of.id}`)}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    <span style={{ fontSize: '0.875rem', whiteSpace: 'nowrap', fontWeight: 500, color: '#0f172a' }}>{cleanNumber}</span>
                                                    {(of.original_of_id || of.version > 1) && versionStr && (
                                                        <span className="status-badge" style={{ fontSize: '0.65rem', padding: '2px 6px', background: '#f8fafc', color: '#475569', border: '1px solid #cbd5e1', lineHeight: 1 }}>
                                                            [{versionStr}]
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td onClick={() => navigate(`/compras/ordens-fornecimento/${of.id}`)}>
                                                <div className="emp-contract-info">
                                                    <span className="emp-contract-number">{of.contract?.number || '-'}</span>
                                                    <span className="emp-contract-type" style={{ maxWidth: '200px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={of.contract?.title}>
                                                        {of.contract?.title || '-'}
                                                    </span>
                                                </div>
                                            </td>
                                            <td onClick={() => navigate(`/compras/ordens-fornecimento/${of.id}`)}>
                                                <span className="title-text">{of.secretariat?.name || '-'}</span>
                                            </td>
                                            <td onClick={() => navigate(`/compras/ordens-fornecimento/${of.id}`)}>
                                                <span className="val-total" style={{ fontWeight: 600, fontStyle: of.status === 'DRAFT' ? 'italic' : 'normal' }}>
                                                    {of.status === 'DRAFT' ? 'OF em edição' : formatCurrency(of.total_amount)}
                                                </span>
                                            </td>
                                            <td onClick={() => navigate(`/compras/ordens-fornecimento/${of.id}`)}>
                                                <span className={`status-badge ${of.status?.toLowerCase()}`}>
                                                    {getStatusLabel(of.status)}
                                                </span>
                                            </td>
                                            <td onClick={() => navigate(`/compras/ordens-fornecimento/${of.id}`)}>
                                                <span className="td-date">
                                                    {of.issue_date ? formatLocalDate(of.issue_date) : '-'}
                                                </span>
                                            </td>
                                            <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                                                <div className="action-buttons-group">
                                                    <button 
                                                        className="action-btn edit" 
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            navigate(`/compras/ordens-fornecimento/${of.id}`);
                                                        }}
                                                    >
                                                        <Eye size={18} />
                                                    </button>

                                                    {/* More Actions Dropdown via Portal */}
                                                    {canWrite && (
                                                    <div className="action-menu-container" style={{ position: 'relative', display: 'flex' }}>
                                                        <button 
                                                            className="action-btn" 
                                                            style={{ color: '#64748b' }}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                const rect = e.currentTarget.getBoundingClientRect();
                                                                setMenuPosition({
                                                                    top: rect.bottom + window.scrollY + 4,
                                                                    left: rect.right + window.scrollX - 160 // 160 is the minWidth
                                                                });
                                                                setOpenActionMenuId(openActionMenuId === of.id ? null : of.id);
                                                            }}
                                                        >
                                                            <MoreVertical size={18} />
                                                        </button>
                                                        
                                                        {openActionMenuId === of.id && createPortal(
                                                            <div 
                                                                className="action-dropdown portal-dropdown"
                                                                style={{
                                                                    position: 'absolute',
                                                                    top: `${menuPosition.top}px`,
                                                                    left: `${menuPosition.left}px`,
                                                                    backgroundColor: '#fff',
                                                                    border: '1px solid #e2e8f0',
                                                                    borderRadius: '8px',
                                                                    boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)',
                                                                    zIndex: 9999,
                                                                    minWidth: '160px',
                                                                    display: 'flex',
                                                                    flexDirection: 'column',
                                                                    padding: '4px 0'
                                                                }}
                                                            >
                                                                <button 
                                                                    className="action-button icon-only" 
                                                                    onClick={(e) => { e.stopPropagation(); navigate(`/compras/ordens-fornecimento/${of.id}`); }}
                                                                    style={{
                                                                        display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '8px 16px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: '0.875rem', color: '#4a5568'
                                                                    }}
                                                                    onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#f7fafc'}
                                                                    onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                                                                >
                                                                    <Eye size={16} /> Visualizar OF
                                                                </button>
                                                                {canWrite && of.status === 'DRAFT' && (
                                                                    <button 
                                                                        onClick={(e) => { e.stopPropagation(); handleIssueOf(of.id); }}
                                                                        disabled={isSubmitting}
                                                                        style={{
                                                                            display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '8px 16px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: '0.875rem', color: '#16a34a', opacity: isSubmitting ? 0.5 : 1
                                                                        }}
                                                                        onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#f0fdf4'}
                                                                        onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                                                                    >
                                                                        <PlayCircle size={16} /> Emitir OF
                                                                    </button>
                                                                )}

                                                                {canWrite && of.status === 'DRAFT' && (
                                                                    <>
                                                                        <div style={{ height: '1px', background: '#f1f5f9', margin: '2px 0' }} />
                                                                        <button 
                                                                            onClick={(e) => { e.stopPropagation(); handleDeleteOf(of.id); }}
                                                                            disabled={isSubmitting}
                                                                            style={{
                                                                                display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '8px 16px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: '0.875rem', color: '#b91c1c', opacity: isSubmitting ? 0.5 : 1
                                                                            }}
                                                                            onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#fef2f2'}
                                                                            onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                                                                        >
                                                                            <Trash2 size={16} /> Excluir Rascunho
                                                                        </button>
                                                                    </>
                                                                )}

                                                                {canWrite && of.status === 'ISSUED' && (
                                                                    <button 
                                                                        onClick={(e) => { e.stopPropagation(); handleCancelOfClick(of); }}
                                                                        disabled={isSubmitting}
                                                                        style={{
                                                                            display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '8px 16px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: '0.875rem', color: '#ef4444', opacity: isSubmitting ? 0.5 : 1
                                                                        }}
                                                                        onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#fef2f2'}
                                                                        onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                                                                    >
                                                                        <XCircle size={16} /> Cancelar OF
                                                                    </button>
                                                                )}

                                                                        {canWrite && of.status === 'ISSUED' && isGestor && (
                                                                            <>
                                                                                <div style={{ height: '1px', background: '#f1f5f9', margin: '2px 0' }} />
                                                                                <button 
                                                                                    onClick={(e) => { 
                                                                                        e.stopPropagation(); 
                                                                                        setOfToAdjustDate(of);
                                                                                        setIsAdjustDateModalOpen(true);
                                                                                        setOpenActionMenuId(null);
                                                                                    }}
                                                                                    disabled={isSubmitting}
                                                                                    style={{
                                                                                        display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '8px 16px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: '0.875rem', color: '#4338ca', opacity: isSubmitting ? 0.5 : 1
                                                                                    }}
                                                                                    onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#eef2ff'}
                                                                                    onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                                                                                >
                                                                                    <FileText size={16} /> Ajustar Data/Referência
                                                                                </button>
                                                                            </>
                                                                        )}

                                                                        {canWrite && of.status === 'ISSUED' && of.is_active === true && (
                                                                            <>
                                                                                <div style={{ height: '1px', background: '#f1f5f9', margin: '2px 0' }} />
                                                                                <button 
                                                                                    onClick={(e) => { e.stopPropagation(); handleRectifyOfClick(of); }}
                                                                            disabled={isSubmitting}
                                                                            style={{
                                                                                display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '8px 16px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: '0.875rem', color: '#d97706', opacity: isSubmitting ? 0.5 : 1
                                                                            }}
                                                                            onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#fffbeb'}
                                                                            onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                                                                        >
                                                                            <FileText size={16} /> Retificar OF
                                                                        </button>
                                                                    </>
                                                                )}
                                                                
                                                                {of.status === 'CANCELED' && (
                                                                    <div style={{ padding: '8px 16px', fontSize: '0.875rem', color: '#94a3b8', fontStyle: 'italic' }}>
                                                                        Sem ações adicionais
                                                                    </div>
                                                                )}
                                                            </div>,
                                                            document.body
                                                        )}
                                                    </div>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>
                    {/* Table Footer */}
                    <div className="table-footer">
                        Exibindo {sortedOfs.length} de {ofs.length} OFs encontradas
                    </div>
                </section>
            </div>
            <NovaOfModal 
                isOpen={isNovaOfModalOpen}
                onClose={() => setIsNovaOfModalOpen(false)}
            />

            {/* Modal Confirmar Exclusão de Rascunho */}
            {ofToDelete && (
                <div className="modal-overlay" onClick={() => setOfToDelete(null)}>
                    <div className="modal-content" style={{ maxWidth: '400px' }} onClick={e => e.stopPropagation()}>
                        <div style={{ padding: '2rem', textAlign: 'center' }}>
                            <div style={{ background: '#fef2f2', width: '64px', height: '64px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 1.5rem auto', color: '#ef4444' }}>
                                <Trash2 size={32} />
                            </div>
                            <h3 style={{ margin: '0 0 0.75rem 0', color: 'var(--text-primary)', fontSize: '1.25rem', fontWeight: 700 }}>Excluir rascunho de OF?</h3>
                            <p style={{ margin: '0 0 2rem 0', color: 'var(--text-secondary)', fontSize: '0.95rem', lineHeight: '1.6' }}>
                                Tem certeza que deseja excluir este rascunho? Esta ação não pode ser desfeita.
                            </p>
                            <div style={{ display: 'flex', gap: '1rem' }}>
                                <button className="btn-secondary" style={{ flex: 1 }} onClick={() => setOfToDelete(null)} disabled={isSubmitting}>
                                    Cancelar
                                </button>
                                <button
                                    className="btn-primary"
                                    style={{ flex: 1, background: '#ef4444', color: 'white', border: 'none' }}
                                    onClick={confirmDeleteOf}
                                    disabled={isSubmitting}
                                >
                                    {isSubmitting ? 'Excluindo...' : 'Excluir rascunho'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal de Retificação */}
            {isRetificationModalOpen && (
                <div className="modal-overlay" onClick={() => setIsRetificationModalOpen(false)}>
                    <div className="modal-content" style={{ maxWidth: '450px' }} onClick={e => e.stopPropagation()}>
                        <div style={{ padding: '2rem' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '1.5rem' }}>
                                <div style={{ background: '#fffbeb', width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d97706' }}>
                                    <FileText size={24} />
                                </div>
                                <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '1.25rem', fontWeight: 700 }}>Retificar Ordem de Fornecimento</h3>
                            </div>
                            
                            <p style={{ margin: '0 0 1.5rem 0', color: 'var(--text-secondary)', fontSize: '0.95rem', lineHeight: '1.5' }}>
                                A OF atual será preservada no histórico com status <strong>Retificada</strong> e uma nova versão em rascunho será criada, mantendo todos os itens atuais.
                            </p>

                            <div style={{ marginBottom: '1.5rem' }}>
                                <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 600, color: '#475569' }}>
                                    Motivo da retificação *
                                </label>
                                <textarea
                                    value={retificationReason}
                                    onChange={(e) => setRetificationReason(e.target.value)}
                                    placeholder="Descreva o motivo pelo qual esta OF está sendo retificada..."
                                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: '1px solid #cbd5e1', minHeight: '100px', resize: 'vertical' }}
                                    disabled={isSubmitting}
                                    autoFocus
                                />
                            </div>

                            <div style={{ display: 'flex', gap: '1rem' }}>
                                <button className="btn-secondary" style={{ flex: 1 }} onClick={() => setIsRetificationModalOpen(false)} disabled={isSubmitting}>
                                    Cancelar
                                </button>
                                <button
                                    className="btn-primary"
                                    style={{ flex: 1, background: '#d97706', color: 'white', border: 'none' }}
                                    onClick={confirmRectifyOf}
                                    disabled={isSubmitting}
                                >
                                    {isSubmitting ? 'Retificando...' : 'Criar retificação'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal de Cancelamento */}
            {isCancelModalOpen && (
                <div className="modal-overlay" onClick={() => setIsCancelModalOpen(false)}>
                    <div className="modal-content" style={{ maxWidth: '450px' }} onClick={e => e.stopPropagation()}>
                        <div style={{ padding: '2rem' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '1.5rem' }}>
                                <div style={{ background: '#fef2f2', width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ef4444' }}>
                                    <XCircle size={24} />
                                </div>
                                <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '1.25rem', fontWeight: 700 }}>Cancelar Ordem de Fornecimento</h3>
                            </div>
                            
                            <p style={{ margin: '0 0 1.5rem 0', color: 'var(--text-secondary)', fontSize: '0.95rem', lineHeight: '1.5' }}>
                                Tem certeza que deseja cancelar a <strong>{ofToCancel?.number}</strong>? O saldo consumido do empenho e do contrato será estornado. Esta ação não pode ser desfeita.
                            </p>

                            <div style={{ marginBottom: '1.5rem' }}>
                                <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', fontWeight: 600, color: '#475569' }}>
                                    Justificativa para o cancelamento *
                                </label>
                                <textarea
                                    value={cancelReason}
                                    onChange={(e) => setCancelReason(e.target.value)}
                                    placeholder="Descreva o motivo pelo qual esta OF está sendo cancelada..."
                                    style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: '1px solid #cbd5e1', minHeight: '100px', resize: 'vertical' }}
                                    disabled={isSubmitting}
                                    autoFocus
                                />
                            </div>

                            <div style={{ display: 'flex', gap: '1rem' }}>
                                <button className="btn-secondary" style={{ flex: 1 }} onClick={() => setIsCancelModalOpen(false)} disabled={isSubmitting}>
                                    Voltar
                                </button>
                                <button
                                    className="btn-primary"
                                    style={{ flex: 1, background: '#ef4444', color: 'white', border: 'none' }}
                                    onClick={confirmCancelOf}
                                    disabled={isSubmitting || !cancelReason.trim()}
                                >
                                    {isSubmitting ? 'Cancelando...' : 'Confirmar Cancelamento'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal de Ajuste de Data e Referência */}
            {isAdjustDateModalOpen && ofToAdjustDate && (
                <AjustarDataReferenciaModal
                    isOpen={isAdjustDateModalOpen}
                    onClose={() => {
                        setIsAdjustDateModalOpen(false);
                        setOfToAdjustDate(null);
                    }}
                    ofData={ofToAdjustDate}
                    onSuccess={() => {
                        setIsAdjustDateModalOpen(false);
                        setOfToAdjustDate(null);
                        setFeedback({ type: 'success', message: 'Data e referência ajustadas com sucesso!' });
                        setTimeout(() => setFeedback(null), 3000);
                        loadData();
                    }}
                />
            )}
        </div>
    );
};

export default OrdensFornecimento;
