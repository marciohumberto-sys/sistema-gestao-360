import React, { useState, useEffect, useMemo, useRef } from 'react';
import { formatCpf } from '../../utils/formatters';
import { 
    CheckCircle2, AlertTriangle, Search, RefreshCw, 
    Activity, Clock, ShieldCheck, User, Eye, 
    ChevronLeft, ChevronRight, ArrowLeft, Info, ListChecks, Loader2,
    Edit2, Save, X, FileText, RotateCcw
} from 'lucide-react';
import './LaboratorioConferencia.css';
import { laboratorioConferenciaService, compareConferenciaProtocolsDesc } from '../../services/api/laboratorioConferencia.service';
import { useAuth } from '../../context/AuthContext';
import { canWriteLaboratorio } from '../../utils/laboratorioAcl';
import { laboratorioResultadosService } from '../../services/api/laboratorioResultados.service';
import ModalSolicitarRecoleta, {
    isLabRecoletaEnabled,
    canExamRequestRecoleta,
    RECOLETA_ORIGIN_STAGES
} from '../../components/laboratorio/ModalSolicitarRecoleta';
import { 
    ATTENDANCE_ORIGINS, 
    formatAttendanceOrigin, 
    formatLabValue, 
    isHemoExam, 
    isHemoMorphologyParameter, 
    expandHemogramaMorphologyAbbreviations, 
    resolveHemoReference, 
    formatHemoReferenceText, 
    expandRcText,
    isCalculatedParameter,
    applyExamCalculations,
    normalizeLabNumericInput,
    formatProtocolDisplay,
    parseOperationalReference
} from '../../utils/laboratorioHelpers';
import { 
    isUriExam, 
    getUriParameterKey, 
    getUriParameterDisplayName, 
    URI_PARAM_CANONICAL_KEYS, 
    expandUriFieldValue 
} from '../../utils/uriHelpers';
import {
    LAB_EXAM_CATEGORIES,
    isCitologiaExam,
    matchesExamCategory,
    isCitologiaShortParam,
    isCitologiaMultilineParam,
    getCitologiaParamCode,
    sortCitologiaParameters
} from '../../utils/citologiaHelpers';

const getLocalDateInputValue = (date = new Date()) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const getPatientAgeDays = (protocol) => {
    if (!protocol) return 365 * 30;
    if (protocol.pacienteDataNasc) {
        const diff = Date.now() - new Date(protocol.pacienteDataNasc).getTime();
        return Math.max(0, Math.floor(diff / (1000 * 60 * 60 * 24)));
    }
    if (protocol.pacienteIdade) {
        const str = String(protocol.pacienteIdade).toLowerCase();
        if (str.includes('ano')) {
            const y = parseInt(str, 10);
            if (!isNaN(y)) return Math.floor(y * 365.25);
        }
        if (str.includes('mês') || str.includes('mes')) {
            const m = parseInt(str, 10);
            if (!isNaN(m)) return Math.floor(m * 30.4);
        }
        if (str.includes('dia')) {
            const d = parseInt(str, 10);
            if (!isNaN(d)) return d;
        }
    }
    return 365 * 30;
};

const getPatientSexGroup = (protocol) => {
    if (!protocol) return 'UNKNOWN';
    const sex = String(protocol.pacienteSexo || protocol.pacienteSexoRaw || '').trim().toUpperCase();
    if (sex === 'M' || sex.startsWith('MASC')) return 'MALE';
    if (sex === 'F' || sex.startsWith('FEM')) return 'FEMALE';
    return 'UNKNOWN';
};

const syncExamCollectionVersion = (examObj, hasCollectionVersion, loadedVersion) => {
    if (!examObj || typeof examObj !== 'object') return examObj;
    const currentlyHas =
        Object.prototype.hasOwnProperty.call(examObj, 'collection_version') &&
        examObj.collection_version !== undefined;

    if (hasCollectionVersion) {
        if (currentlyHas && examObj.collection_version === loadedVersion) {
            return examObj;
        }
        return { ...examObj, collection_version: loadedVersion };
    }

    if (!Object.prototype.hasOwnProperty.call(examObj, 'collection_version')) {
        return examObj;
    }
    const copy = { ...examObj };
    delete copy.collection_version;
    return copy;
};

const LaboratorioConferencia = () => {
    const [searchFilters, setSearchFilters] = useState({
        date: '',
        protocol: '',
        patient: '',
        patientCode: '',
        attendance_origin: '',
        status: 'TODOS'
    });

    const { tenantLink, isSuperAdmin, authUser, loading: authLoading } = useAuth();
    const role = isSuperAdmin ? 'SUPERADMIN' : (tenantLink?.role || 'VISUALIZADOR');
    const currentUserRole = isSuperAdmin ? 'SUPERADMIN' : String(tenantLink?.role || tenantLink?.profile || '').trim().toUpperCase();

    const [activeCategory, setActiveCategory] = useState(LAB_EXAM_CATEGORIES.GERAIS);
    const activeCategoryRef = useRef(LAB_EXAM_CATEGORIES.GERAIS);
    const searchRequestIdRef = useRef(0);
    const detailRequestIdRef = useRef(0);
    const selectedExamIdRef = useRef(null);
    const initialSearchDoneRef = useRef(false);
    const activeQueueFiltersRef = useRef(null);
    const navigatingLockRef = useRef(false);

    const [localSearch, setLocalSearch] = useState('');
    const [selectedProtocol, setSelectedProtocol] = useState(null);
    const [navigatingDirection, setNavigatingDirection] = useState(null); // 'prev' | 'next' | null

    const [isEditingProtocol, setIsEditingProtocol] = useState(false);
    const [directProtocolValue, setDirectProtocolValue] = useState('');
    const directProtocolRef = useRef(null);

    const [isEditingPatientCode, setIsEditingPatientCode] = useState(false);
    const [directPatientCodeValue, setDirectPatientCodeValue] = useState('');
    const directPatientCodeRef = useRef(null);

    const [disambiguationOptions, setDisambiguationOptions] = useState(null);

    const currentTenantId = tenantLink?.tenant_id || tenantLink?.id || selectedProtocol?.tenant_id || null;

    const queueListRef = useRef(null);
    const queueScrollPosRef = useRef(0);
    const sentinelRef = useRef(null);

    const PAGE_SIZE = 25;
    const [displayedCount, setDisplayedCount] = useState(PAGE_SIZE);
    const [queueNextOffset, setQueueNextOffset] = useState(0);
    const [queueHasMore, setQueueHasMore] = useState(false);
    const [loadingMoreQueue, setLoadingMoreQueue] = useState(false);

    const [loading, setLoading] = useState(false);
    const [searchResults, setSearchResults] = useState([]);
    
    const [selectedExam, setSelectedExam] = useState(null);

    const canSeeReopenButton = canWriteLaboratorio(role);
    const isOwnerOfReleasedResult = selectedExam && (selectedExam.checked_by === authUser?.id || selectedExam.released_by === authUser?.id);
    const [examDetails, setExamDetails] = useState([]);
    const [loadingDetails, setLoadingDetails] = useState(false);
    
    const [saving, setSaving] = useState(false);
    const [returning, setReturning] = useState(false);
    const [feedbackMsg, setFeedbackMsg] = useState(null);

    const [editingParam, setEditingParam] = useState(null);
    const [showUnsavedModal, setShowUnsavedModal] = useState(false);
    const [pendingAction, setPendingAction] = useState(null);

    const [showReopenModal, setShowReopenModal] = useState(false);
    const [reopeningResult, setReopeningResult] = useState(false);
    const [showRecoletaModal, setShowRecoletaModal] = useState(false);
    const [recoletaModalTarget, setRecoletaModalTarget] = useState(null);
    const attendanceExamMetaCacheRef = useRef(new Map());
    const recoletaFeatureEnabled = isLabRecoletaEnabled();
    // Só autoriza ações após leitura coerente dos valores, status e versão do exame.
    const loadedCollectionRef = useRef(null);
    const getExpectedCollectionVersion = (resultId, expectedStatus) => {
        const snapshot = loadedCollectionRef.current;
        if (loading || loadingDetails || selectedProtocol?.isTransitioning ||
            selectedExamIdRef.current !== resultId || selectedExam?.id !== resultId ||
            snapshot?.id !== resultId || snapshot.requestId !== detailRequestIdRef.current ||
            !Number.isInteger(snapshot.version) || snapshot.version < 0 ||
            snapshot.version !== selectedExam.collection_version ||
            snapshot.status !== expectedStatus || selectedExam.status !== expectedStatus) {
            throw new Error('Os dados do exame estão desatualizados ou incompletos. Recarregue o exame antes de continuar.');
        }
        return snapshot.version;
    };

    const activeExamTabRef = useRef(null);
    const handleConfirmarConferenciaRef = useRef(null);
    const handleNavigateProtocolRef = useRef(null);
    const examTabsRef = useRef(null);
    const [tabScrollState, setTabScrollState] = useState({
        hasOverflow: false,
        canScrollLeft: false,
        canScrollRight: false
    });

    const isOperationInProgress = saving || returning || reopeningResult;
    const canSolicitarRecoleta =
        recoletaFeatureEnabled &&
        !selectedProtocol?.isTransitioning &&
        !loadingDetails &&
        canWriteLaboratorio(role) &&
        canExamRequestRecoleta(selectedExam) &&
        loadedCollectionRef.current?.id === selectedExam?.id &&
        loadedCollectionRef.current?.requestId === detailRequestIdRef.current &&
        loadedCollectionRef.current?.version === selectedExam?.collection_version &&
        loadedCollectionRef.current?.status === selectedExam?.status;

    const handleOpenReopenModal = () => {
        if (selectedExam?.status !== 'LIBERADO' || !canSeeReopenButton || !isOwnerOfReleasedResult || reopeningResult) return;
        if (!matchesExamCategory(selectedExam?.exameCodigo, activeCategoryRef.current)) return;
        setShowReopenModal(true);
    };

    const handleConfirmReopen = async () => {
        if (!selectedExam?.id || reopeningResult) return;
        const reopenExamSnapshot = selectedExam;
        const reopenExamId = selectedExam.id;
        const reopenReqId = detailRequestIdRef.current;
        const reopenCategory = activeCategoryRef.current;
        if (!matchesExamCategory(selectedExam.exameCodigo, reopenCategory)) return;

        try {
            setReopeningResult(true);
            setFeedbackMsg(null);

            if (recoletaFeatureEnabled) {
                await laboratorioResultadosService.reabrirResultadoParaCorrecaoVersionado(
                    reopenExamId, getExpectedCollectionVersion(reopenExamId, 'LIBERADO')
                );
            } else {
                await laboratorioResultadosService.reabrirResultadoParaCorrecao(reopenExamId);
            }
            if (
                activeCategoryRef.current !== reopenCategory ||
                selectedExamIdRef.current !== reopenExamId ||
                detailRequestIdRef.current !== reopenReqId
            ) {
                return;
            }
            
            setShowReopenModal(false);

            setFeedbackMsg({
                type: 'success',
                text: 'Exame reaberto para correção. Após salvar, ele deverá ser conferido novamente.'
            });
            setTimeout(() => setFeedbackMsg(null), 5000);

            // Atualiza status localmente para 'DIGITADO' e recarrega os dados da tela
            const updatedExam = { ...reopenExamSnapshot, status: 'DIGITADO' };

            const updatedProtocol = {
                ...selectedProtocol,
                exams: selectedProtocol.exams.map(e => e.id === reopenExamId ? updatedExam : e)
            };
            setSelectedProtocol(updatedProtocol);

            const updatedSearchResults = searchResults.map(ex => 
                ex.id === reopenExamId ? { ...ex, status: 'DIGITADO' } : ex
            );
            updatedSearchResults.totalAttendancesReal = searchResults.totalAttendancesReal;
            setSearchResults(updatedSearchResults);
            
            // Recarrega apenas os dados do exame sem tirar o usuário do lugar
            await handleSelectExam(updatedExam);
            
        } catch (error) {
            if (activeCategoryRef.current !== reopenCategory) return;
            console.error('[LaboratorioConferencia] Erro ao reabrir resultado:', error);
            setFeedbackMsg({
                type: 'error',
                text: error?.message || 'Não foi possível reabrir o exame para correção.'
            });
            setTimeout(() => setFeedbackMsg(null), 6000);
        } finally {
            setReopeningResult(false);
        }
    };

    const checkTabsScroll = () => {
        const el = examTabsRef.current;
        if (!el) return;
        const hasOverflow = el.scrollWidth > el.clientWidth + 2;
        const canScrollLeft = hasOverflow && el.scrollLeft > 5;
        const canScrollRight = hasOverflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 5;
        setTabScrollState({
            hasOverflow,
            canScrollLeft,
            canScrollRight
        });
    };

    const handleScrollTabs = (direction) => {
        const el = examTabsRef.current;
        if (!el) return;
        el.scrollBy({
            left: direction * 250,
            behavior: 'smooth'
        });
    };

    // Carregamento inicial único após hidratação do vínculo de tenant
    useEffect(() => {
        if (authLoading || initialSearchDoneRef.current) return;
        initialSearchDoneRef.current = true;
        handleSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authLoading]);

    // Atalhos de teclado globais
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (showRecoletaModal) return;
            if (e.key === 'Escape') {
                if (disambiguationOptions) {
                    setDisambiguationOptions(null);
                    return;
                }
                if (showReopenModal && !reopeningResult) {
                    setShowReopenModal(false);
                    return;
                }
                if (showUnsavedModal) {
                    setShowUnsavedModal(false);
                    setPendingAction(null);
                    return;
                }
                if (editingParam) {
                    setEditingParam(null);
                }
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                if (showUnsavedModal || disambiguationOptions || showReopenModal || showRecoletaModal) return;
                if (!selectedExam || saving || returning || loadingDetails) return;
                e.preventDefault();
                handleConfirmarConferenciaRef.current?.();
                return;
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                if (showUnsavedModal || disambiguationOptions || showReopenModal || showRecoletaModal) return;
                if (!selectedProtocol || loading || saving || returning || reopeningResult) return;

                const target = e.target;
                const tagName = target?.tagName?.toLowerCase();
                const isEditable =
                    tagName === 'input' ||
                    tagName === 'textarea' ||
                    tagName === 'select' ||
                    Boolean(target?.isContentEditable);

                if (isEditable) return;

                if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    handleNavigateProtocolRef.current?.('prev');
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    handleNavigateProtocolRef.current?.('next');
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [showUnsavedModal, disambiguationOptions, showReopenModal, showRecoletaModal, reopeningResult, selectedProtocol, selectedExam, loading, saving, returning, loadingDetails, editingParam]);

    // Scroll listeners das abas de exames no modo de conferência
    useEffect(() => {
        const el = examTabsRef.current;
        if (!el) return;

        checkTabsScroll();

        const onScroll = () => checkTabsScroll();
        el.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll);

        let ro = null;
        if (typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(() => checkTabsScroll());
            ro.observe(el);
        }

        return () => {
            el.removeEventListener('scroll', onScroll);
            window.removeEventListener('resize', onScroll);
            if (ro) ro.disconnect();
        };
    }, [selectedProtocol?.attendance_id, selectedProtocol?.protocolo, selectedProtocol?.exams]);

    useEffect(() => {
        if (activeExamTabRef.current) {
            activeExamTabRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
            const timer = setTimeout(checkTabsScroll, 350);
            return () => clearTimeout(timer);
        }
    }, [selectedExam?.id]);

    // Restauração da posição de scroll ao voltar para a Fila
    useEffect(() => {
        if (!selectedProtocol && queueListRef.current) {
            const timer = setTimeout(() => {
                if (queueListRef.current) {
                    queueListRef.current.scrollTop = queueScrollPosRef.current;
                }
            }, 30);
            return () => clearTimeout(timer);
        }
    }, [selectedProtocol]);

    const handleFilterKeyDown = (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            handleSearch();
        }
    };

    const filteredResults = useMemo(() => {
        const categoryFiltered = (searchResults || []).filter(item =>
            matchesExamCategory(item.exameCodigo, activeCategory)
        );
        if (!localSearch) return categoryFiltered;
        const lower = localSearch.toLowerCase().trim();
        const removeAccents = str => str.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const term = removeAccents(lower);

        return categoryFiltered.filter(item => {
            const pRaw = removeAccents((item.protocolo || '').toLowerCase());
            const pFmt = removeAccents(formatProtocolDisplay(item.protocolo, '').toLowerCase());
            const pCode = removeAccents(String(item.pacienteCode || '').toLowerCase());
            const n = removeAccents((item.pacienteNome || '').toLowerCase());
            const ec = removeAccents((item.exameCodigo || '').toLowerCase());
            const en = removeAccents((item.exameNome || '').toLowerCase());
            const cns = removeAccents((item.pacienteCns || '').toLowerCase());
            const cpf = removeAccents((item.pacienteCpf || '').toLowerCase());

            return pRaw.includes(term) || pFmt.includes(term) || pCode.includes(term) || n.includes(term) || ec.includes(term) || en.includes(term) || cns.includes(term) || cpf.includes(term);
        });
    }, [searchResults, localSearch, activeCategory]);

    const groupedProtocols = useMemo(() => {
        const groups = new Map();
        filteredResults.forEach(ex => {
            const groupKey = ex.attendance_id || ex.protocolo;
            if (!groups.has(groupKey)) {
                groups.set(groupKey, {
                    attendance_id: ex.attendance_id || null,
                    tenant_id: ex.tenant_id || null,
                    protocolo: ex.protocolo,
                    dataAtendimento: ex.dataAtendimento,
                    pacienteNome: ex.pacienteNome,
                    pacienteIdade: ex.pacienteIdade,
                    pacienteSexo: ex.pacienteSexo,
                    pacienteCns: ex.pacienteCns,
                    pacienteCpf: ex.pacienteCpf,
                    pacienteCode: ex.pacienteCode,
                    pacienteDataNasc: ex.pacienteDataNasc,
                    pacienteSexoRaw: ex.pacienteSexoRaw,
                    convenio: ex.convenio,
                    medico: ex.medico,
                    local_entrega: ex.local_entrega,
                    attendance_origin: ex.attendance_origin,
                    exams: []
                });
            }
            groups.get(groupKey).exams.push(ex);
        });
        return Array.from(groups.values()).sort((a, b) =>
            compareConferenciaProtocolsDesc(a.protocolo, b.protocolo, a.attendance_id, b.attendance_id)
        );
    }, [filteredResults]);

    // Lista paginada progressivamente (50 em 50)
    const displayedProtocols = useMemo(() => {
        return groupedProtocols.slice(0, displayedCount);
    }, [groupedProtocols, displayedCount]);

    // Reset da paginação ao filtrar localmente
    useEffect(() => {
        setDisplayedCount(PAGE_SIZE);
    }, [localSearch]);

    const handleLoadMoreQueue = async () => {
        if (loading || loadingMoreQueue || !queueHasMore) return;
        const requestId = searchRequestIdRef.current;
        const targetCategory = activeCategoryRef.current;

        try {
            setLoadingMoreQueue(true);
            const baseFilters = activeQueueFiltersRef.current || {
                ...searchFilters,
                dataInicial: searchFilters.date,
                categoria: targetCategory,
                tenantId: currentTenantId
            };

            const nextData = await laboratorioConferenciaService.buscarExamesParaConferencia({
                ...baseFilters,
                categoria: targetCategory,
                tenantId: baseFilters.tenantId || currentTenantId,
                offset: queueNextOffset,
                limit: PAGE_SIZE
            });

            if (requestId !== searchRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }

            const validNext = (nextData || []).filter(ex => matchesExamCategory(ex.exameCodigo, targetCategory));

            setSearchResults(prev => {
                const current = prev || [];
                const seenIds = new Set(current.map(item => item.id));
                const appended = validNext.filter(item => !seenIds.has(item.id));
                const merged = [...current, ...appended];
                merged.totalAttendancesReal = nextData?.hasMore
                    ? null
                    : new Set(merged.map(f => f.attendance_id || f.protocolo)).size;
                return merged;
            });

            setQueueNextOffset(nextData?.nextOffset ?? (queueNextOffset + PAGE_SIZE));
            setQueueHasMore(Boolean(nextData?.hasMore));
            setDisplayedCount(prev => prev + PAGE_SIZE);
        } catch (err) {
            if (requestId !== searchRequestIdRef.current) return;
            console.error('[LaboratorioConferencia] Erro ao carregar mais itens da fila:', err);
        } finally {
            if (requestId === searchRequestIdRef.current) {
                setLoadingMoreQueue(false);
            }
        }
    };

    // Rolagem progressiva da fila (infinite scroll real)
    const handleQueueScroll = (e) => {
        const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
        queueScrollPosRef.current = scrollTop;
        if (scrollHeight - scrollTop - clientHeight < 280) {
            if (displayedCount < groupedProtocols.length) {
                setDisplayedCount(prev => Math.min(prev + PAGE_SIZE, groupedProtocols.length));
            } else if (queueHasMore && !loadingMoreQueue && !loading) {
                handleLoadMoreQueue();
            }
        }
    };

    // Observer na sentinela para carregamento contínuo ao chegar ao fim da lista
    useEffect(() => {
        if (selectedProtocol || !sentinelRef.current) return;
        if (loading || loadingMoreQueue) return;

        const observer = new IntersectionObserver((entries) => {
            if (entries[0]?.isIntersecting) {
                if (displayedCount < groupedProtocols.length) {
                    setDisplayedCount(prev => Math.min(prev + PAGE_SIZE, groupedProtocols.length));
                } else if (queueHasMore) {
                    handleLoadMoreQueue();
                }
            }
        }, {
            root: queueListRef.current,
            rootMargin: '200px',
            threshold: 0.1
        });
        observer.observe(sentinelRef.current);
        return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedProtocol, groupedProtocols.length, displayedCount, queueHasMore, queueNextOffset, loading, loadingMoreQueue]);

    // Sincronização não-destrutiva do atendimento aberto quando proveniente da fila
    // (nunca descarta um atendimento aberto pelas setas ou busca direta fora da fila filtrada)
    useEffect(() => {
        if (!selectedProtocol || selectedProtocol.openedDirectly || navigatingLockRef.current) return;
        const found = groupedProtocols.find(g =>
            (g.attendance_id && selectedProtocol.attendance_id)
                ? g.attendance_id === selectedProtocol.attendance_id
                : g.protocolo === selectedProtocol.protocolo
        );
        if (found) {
            setSelectedProtocol(found);
            if (selectedExam && !found.exams.find(e => e.id === selectedExam.id)) {
                if (found.exams.length > 0) {
                    handleSelectExam(found.exams[0]);
                } else {
                    detailRequestIdRef.current += 1;
                    selectedExamIdRef.current = null;
                    setSelectedExam(null);
                    setExamDetails([]);
                }
            }
        }
    }, [groupedProtocols]);

    const handleSearch = async (categoryOverride = null) => {
        const targetCategory =
            categoryOverride === LAB_EXAM_CATEGORIES.GERAIS || categoryOverride === LAB_EXAM_CATEGORIES.CITOLOGIA
                ? categoryOverride
                : activeCategoryRef.current;
        const requestId = ++searchRequestIdRef.current;
        detailRequestIdRef.current += 1;

        try {
            setLoading(true);
            setLoadingMoreQueue(false);
            setDisplayedCount(PAGE_SIZE);
            setQueueNextOffset(0);
            setQueueHasMore(false);
            queueScrollPosRef.current = 0;
            if (queueListRef.current) {
                queueListRef.current.scrollTop = 0;
            }

            const queryFilters = {
                ...searchFilters,
                dataInicial: searchFilters.date,
                categoria: targetCategory,
                tenantId: currentTenantId
            };
            activeQueueFiltersRef.current = queryFilters;

            const data = await laboratorioConferenciaService.buscarExamesParaConferencia({
                ...queryFilters,
                offset: 0,
                limit: PAGE_SIZE
            });
            if (requestId !== searchRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }
            const validData = (data || []).filter(ex => matchesExamCategory(ex.exameCodigo, targetCategory));
            validData.totalAttendancesReal = data?.totalAttendancesReal;
            setSearchResults(validData);
            setQueueNextOffset(data?.nextOffset ?? PAGE_SIZE);
            setQueueHasMore(Boolean(data?.hasMore));
            detailRequestIdRef.current += 1;
            selectedExamIdRef.current = null;
            setSelectedProtocol(null);
            setSelectedExam(null);
            setExamDetails([]);
            setEditingParam(null);
            setFeedbackMsg(null);
        } catch (error) {
            if (requestId !== searchRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }
            console.error('Erro na busca', error);
            setFeedbackMsg({ type: 'error', text: 'Erro ao buscar exames para conferência.' });
            setTimeout(() => setFeedbackMsg(null), 5000);
        } finally {
            if (requestId === searchRequestIdRef.current) {
                setLoading(false);
            }
        }
    };

    const applyCategorySwitch = (targetCategory) => {
        activeCategoryRef.current = targetCategory;
        setActiveCategory(targetCategory);
        detailRequestIdRef.current += 1;
        navigatingLockRef.current = false;
        setNavigatingDirection(null);
        setDisplayedCount(PAGE_SIZE);
        setQueueNextOffset(0);
        setQueueHasMore(false);
        setLoadingMoreQueue(false);
        queueScrollPosRef.current = 0;
        if (queueListRef.current) {
            queueListRef.current.scrollTop = 0;
        }
        setSearchResults([]);
        selectedExamIdRef.current = null;
        setSelectedProtocol(null);
        setSelectedExam(null);
        setExamDetails([]);
        setEditingParam(null);
        setIsEditingProtocol(false);
        setIsEditingPatientCode(false);
        setDisambiguationOptions(null);
        setShowReopenModal(false);
        setShowRecoletaModal(false);
        setRecoletaModalTarget(null);
        setFeedbackMsg(null);
        handleSearch(targetCategory);
    };

    const handleCategoryTabClick = (targetCategory) => {
        if (targetCategory === activeCategory || isOperationInProgress) return;
        if (editingParam) {
            setPendingAction(() => () => applyCategorySwitch(targetCategory));
            setShowUnsavedModal(true);
            return;
        }
        applyCategorySwitch(targetCategory);
    };

    const handleSelectExam = async (exam) => {
        const targetCategory = activeCategoryRef.current;
        if (!exam || !matchesExamCategory(exam.exameCodigo, targetCategory)) return;
        const detailReqId = ++detailRequestIdRef.current;
        selectedExamIdRef.current = exam.id;

        const cachedMeta = recoletaFeatureEnabled
            ? attendanceExamMetaCacheRef.current.get(exam.id)
            : null;
        const initialExam =
            recoletaFeatureEnabled && !exam.attendance_exam_id && cachedMeta?.attendance_exam_id
                ? { ...exam, attendance_exam_id: cachedMeta.attendance_exam_id }
                : exam;

        try {
            setSelectedExam(initialExam);
            setExamDetails([]);
            setLoadingDetails(true);
            setEditingParam(null);

            const targetAttendanceId = initialExam.attendance_id || selectedProtocol?.attendance_id || null;
            const shouldFetchAttendanceExamMeta =
                recoletaFeatureEnabled &&
                !initialExam.attendance_exam_id &&
                Boolean(targetAttendanceId);

            const metaPromise = shouldFetchAttendanceExamMeta
                ? laboratorioResultadosService
                    .getResultadosPendentes(
                        initialExam.protocolo || selectedProtocol?.protocolo || null,
                        {
                            attendanceId: targetAttendanceId,
                            tenantId:
                                initialExam.tenant_id ||
                                selectedProtocol?.tenant_id ||
                                currentTenantId ||
                                null,
                            categoria: targetCategory
                        }
                    )
                    .catch(() => [])
                : Promise.resolve(null);

            const [detalhes, metaData] = await Promise.all([
                laboratorioConferenciaService.carregarDetalhesResultado(initialExam.id),
                metaPromise
            ]);

            if (
                detailReqId !== detailRequestIdRef.current ||
                selectedExamIdRef.current !== initialExam.id ||
                activeCategoryRef.current !== targetCategory
            ) {
                return;
            }

            let resolvedAttendanceExamId = detalhes?.attendance_exam_id || initialExam.attendance_exam_id || null;
            if (recoletaFeatureEnabled && Array.isArray(metaData) && metaData[0]?.resultados) {
                for (const resRow of metaData[0].resultados) {
                    if (resRow?.id && resRow.attendance_exam_id) {
                        attendanceExamMetaCacheRef.current.set(resRow.id, {
                            attendance_exam_id: resRow.attendance_exam_id,
                            collection_date: resRow.collection_date || metaData[0].attendance_date || null
                        });
                    }
                }
                if (!resolvedAttendanceExamId) {
                    resolvedAttendanceExamId =
                        attendanceExamMetaCacheRef.current.get(initialExam.id)?.attendance_exam_id || null;
                }
            }

            if (detalhes && typeof detalhes.hasCollectionVersion === 'boolean') {
                const hasVersion = detalhes.hasCollectionVersion;
                const loadedVersion = detalhes.collection_version;
                setSelectedExam(prev => {
                    if (!prev || prev.id !== initialExam.id) return prev;
                    const withVersion = syncExamCollectionVersion(prev, hasVersion, loadedVersion);
                    if (recoletaFeatureEnabled && loadedVersion > 0) return { ...withVersion, attendance_exam_id: resolvedAttendanceExamId, collection_date: detalhes.collection_date || null };
                    if (resolvedAttendanceExamId && !withVersion.attendance_exam_id) {
                        return { ...withVersion, attendance_exam_id: resolvedAttendanceExamId };
                    }
                    return withVersion;
                });
                setSelectedProtocol(prev => {
                    if (!prev || !Array.isArray(prev.exams)) return prev;
                    let changed = false;
                    const nextExams = prev.exams.map(e => {
                        if (e.id !== initialExam.id) return e;
                        let synced = syncExamCollectionVersion(e, hasVersion, loadedVersion);
                        if (recoletaFeatureEnabled && loadedVersion > 0) synced = { ...synced, collection_date: detalhes.collection_date || null };
                        if (resolvedAttendanceExamId && !synced.attendance_exam_id) {
                            synced = { ...synced, attendance_exam_id: resolvedAttendanceExamId };
                        }
                        if (synced !== e) changed = true;
                        return synced;
                    });
                    return changed ? { ...prev, exams: nextExams } : prev;
                });
                setSearchResults(prev => {
                    if (!Array.isArray(prev)) return prev;
                    let changed = false;
                    const mapped = prev.map(e => {
                        if (e.id !== initialExam.id) return e;
                        let synced = syncExamCollectionVersion(e, hasVersion, loadedVersion);
                        if (recoletaFeatureEnabled && loadedVersion > 0) synced = { ...synced, collection_date: detalhes.collection_date || null };
                        if (resolvedAttendanceExamId && !synced.attendance_exam_id) {
                            synced = { ...synced, attendance_exam_id: resolvedAttendanceExamId };
                        }
                        if (synced !== e) changed = true;
                        return synced;
                    });
                    if (!changed) return prev;
                    mapped.totalAttendancesReal = prev.totalAttendancesReal;
                    return mapped;
                });
            } else if (resolvedAttendanceExamId) {
                setSelectedExam(prev =>
                    prev && prev.id === initialExam.id && !prev.attendance_exam_id
                        ? { ...prev, attendance_exam_id: resolvedAttendanceExamId }
                        : prev
                );
            }
            loadedCollectionRef.current = {
                id: detalhes?.loadedResultId,
                status: detalhes?.loadedResultStatus,
                version: detalhes?.hasCollectionVersion ? detalhes.collection_version : undefined,
                requestId: detailReqId
            };
            setExamDetails(detalhes);
            setFeedbackMsg(null);
        } catch (error) {
            if (
                detailReqId !== detailRequestIdRef.current ||
                selectedExamIdRef.current !== exam.id ||
                activeCategoryRef.current !== targetCategory
            ) {
                return;
            }
            console.error('Erro ao carregar detalhes', error);
            setFeedbackMsg({ type: 'error', text: 'Erro ao carregar os parâmetros do exame.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
        } finally {
            if (detailReqId === detailRequestIdRef.current && selectedExamIdRef.current === exam.id) {
                setLoadingDetails(false);
            }
        }
    };

    const handleSelectExamWithCheck = (exam) => {
        if (navigatingLockRef.current || loading || isOperationInProgress) return;
        if (editingParam) {
            setPendingAction(() => () => handleSelectExam(exam));
            setShowUnsavedModal(true);
        } else {
            handleSelectExam(exam);
        }
    };

    const handleOpenConference = (group) => {
        if (editingParam) {
            setPendingAction(() => () => handleOpenConference(group));
            setShowUnsavedModal(true);
            return;
        }

        // Salvar a posição atual de scroll da fila
        if (queueListRef.current) {
            queueScrollPosRef.current = queueListRef.current.scrollTop;
        }

        const targetCategory = activeCategoryRef.current;
        const compatibleExams = (group?.exams || []).filter(ex => matchesExamCategory(ex.exameCodigo, targetCategory));
        const safeGroup = { ...group, openedDirectly: false, exams: compatibleExams };

        setIsEditingProtocol(false);
        setIsEditingPatientCode(false);
        setSelectedProtocol(safeGroup);
        if (safeGroup.exams.length > 0) {
            const firstPending = safeGroup.exams.find(ex => ex.status === 'DIGITADO');
            handleSelectExam(firstPending || safeGroup.exams[0]);
        } else {
            detailRequestIdRef.current += 1;
            selectedExamIdRef.current = null;
            setSelectedExam(null);
            setExamDetails([]);
        }
    };

    const buildDirectConferenceGroups = (items) => {
        const grouped = new Map();
        (items || []).forEach(ex => {
            const key = ex.attendance_id || ex.protocolo;
            if (!grouped.has(key)) {
                grouped.set(key, {
                    attendance_id: ex.attendance_id || null,
                    tenant_id: ex.tenant_id || null,
                    protocolo: ex.protocolo,
                    pacienteCode: ex.pacienteCode,
                    pacienteNome: ex.pacienteNome,
                    pacienteIdade: ex.pacienteIdade,
                    pacienteSexo: ex.pacienteSexo,
                    pacienteSexoRaw: ex.pacienteSexoRaw,
                    pacienteDataNasc: ex.pacienteDataNasc,
                    pacienteCns: ex.pacienteCns,
                    pacienteCpf: ex.pacienteCpf,
                    convenio: ex.convenio,
                    medico: ex.medico,
                    local_entrega: ex.local_entrega,
                    attendance_origin: ex.attendance_origin,
                    dataAtendimento: ex.dataAtendimento,
                    openedDirectly: true,
                    exams: []
                });
            }
            grouped.get(key).exams.push(ex);
        });

        return Array.from(grouped.values()).sort((a, b) =>
            compareConferenciaProtocolsDesc(a.protocolo, b.protocolo, a.attendance_id, b.attendance_id)
        );
    };

    const activateConferenceGroup = (group) => {
        if (!group) return;
        setDisambiguationOptions(null);
        setIsEditingProtocol(false);
        setIsEditingPatientCode(false);
        setSelectedProtocol({ ...group, openedDirectly: true });
        if (group.exams && group.exams.length > 0) {
            const firstPending = group.exams.find(ex => ex.status === 'DIGITADO');
            handleSelectExam(firstPending || group.exams[0]);
        } else {
            detailRequestIdRef.current += 1;
            selectedExamIdRef.current = null;
            setSelectedExam(null);
            setExamDetails([]);
        }
    };

    const openConferenceGroupWithCheck = (group) => {
        if (!group) return;
        const doOpen = () => {
            if (group.exams && group.exams.length > 0) {
                activateConferenceGroup(group);
            } else if (group.attendance_id) {
                fetchAndOpenAttendance({
                    attendanceId: group.attendance_id,
                    protocolNumber: group.protocolo || null,
                    tenantId: group.tenant_id || selectedProtocol?.tenant_id || currentTenantId || null,
                    categoryOverride: activeCategoryRef.current
                });
            } else {
                activateConferenceGroup(group);
            }
        };
        if (editingParam) {
            setDisambiguationOptions(null);
            setIsEditingProtocol(false);
            setIsEditingPatientCode(false);
            setPendingAction(() => doOpen);
            setShowUnsavedModal(true);
            return;
        }
        setDisambiguationOptions(null);
        doOpen();
    };

    const fetchAndOpenAttendance = async ({ attendanceId, protocolNumber = null, tenantId = null, categoryOverride = null } = {}) => {
        if (!attendanceId) return;
        const targetCategory =
            categoryOverride === LAB_EXAM_CATEGORIES.GERAIS || categoryOverride === LAB_EXAM_CATEGORIES.CITOLOGIA
                ? categoryOverride
                : activeCategoryRef.current;
        const effectiveTenantId = tenantId || selectedProtocol?.tenant_id || currentTenantId || null;
        const previousProtocolSnapshot = selectedProtocol && !selectedProtocol.isTransitioning ? selectedProtocol : null;
        const previousExamSnapshot = selectedExam;
        const previousDetailsSnapshot = examDetails;
        const navReqId = ++detailRequestIdRef.current;

        try {
            setLoading(true);
            if (!selectedProtocol && queueListRef.current) {
                queueScrollPosRef.current = queueListRef.current.scrollTop;
            }

            // Substitui imediatamente o atendimento anterior por um estado de carregamento vinculado ao protocolo de destino
            setSelectedProtocol({
                attendance_id: attendanceId,
                tenant_id: effectiveTenantId,
                protocolo: protocolNumber || '',
                isTransitioning: true,
                openedDirectly: true,
                exams: []
            });
            selectedExamIdRef.current = null;
            setSelectedExam(null);
            setExamDetails([]);
            setEditingParam(null);

            const data = await laboratorioConferenciaService.buscarExamesParaConferencia({
                attendanceId,
                status: 'TODOS',
                categoria: targetCategory,
                tenantId: effectiveTenantId
            });

            if (navReqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }

            const compatibleData = (data || []).filter(ex => matchesExamCategory(ex.exameCodigo, targetCategory));

            if (compatibleData.length === 0) {
                if (previousProtocolSnapshot) {
                    setSelectedProtocol(previousProtocolSnapshot);
                    selectedExamIdRef.current = previousExamSnapshot?.id || null;
                    setSelectedExam(previousExamSnapshot);
                    setExamDetails(previousDetailsSnapshot);
                } else {
                    setSelectedProtocol(null);
                }
                setFeedbackMsg({ type: 'info', text: 'Atendimento não encontrado ou sem exames para conferência nesta categoria.' });
                setTimeout(() => setFeedbackMsg(null), 3000);
                return;
            }

            const groupsArray = buildDirectConferenceGroups(compatibleData);
            if (groupsArray.length > 0) {
                // Finalizar a navegação ANTES de handleSelectExam incrementar detailRequestIdRef.
                // O carregamento dos parâmetros passa a ser controlado por loadingDetails.
                setLoading(false);
                setNavigatingDirection(null);
                navigatingLockRef.current = false;
                activateConferenceGroup(groupsArray[0]);
            }
        } catch (err) {
            if (navReqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }
            console.error('Erro fetchAndOpenAttendance:', err);
            if (previousProtocolSnapshot) {
                setSelectedProtocol(previousProtocolSnapshot);
                selectedExamIdRef.current = previousExamSnapshot?.id || null;
                setSelectedExam(previousExamSnapshot);
                setExamDetails(previousDetailsSnapshot);
            } else {
                setSelectedProtocol(null);
            }
            setFeedbackMsg({ type: 'error', text: 'Erro ao abrir o atendimento.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
        } finally {
            if (navReqId === detailRequestIdRef.current) {
                setLoading(false);
                setNavigatingDirection(null);
                navigatingLockRef.current = false;
            }
        }
    };

    const handleDirectProtocolSubmit = async () => {
        if (navigatingLockRef.current || loading) return;
        if (!directProtocolValue || !directProtocolValue.trim()) {
            setIsEditingProtocol(false);
            return;
        }

        const rawTerm = directProtocolValue.trim();
        const parsed = parseOperationalReference(rawTerm);
        if (parsed.kind === 'EMPTY') {
            setIsEditingProtocol(false);
            return;
        }
        if (parsed.kind === 'OTHER') {
            setFeedbackMsg({
                type: 'error',
                text: 'Formato de protocolo inválido. Informe 2026-5513, LAB-2026-5513 ou 5513.'
            });
            setTimeout(() => setFeedbackMsg(null), 4000);
            if (directProtocolRef.current) {
                directProtocolRef.current.focus();
                directProtocolRef.current.select();
            }
            return;
        }

        const targetCategory = activeCategoryRef.current;
        const effectiveTenantId = selectedProtocol?.tenant_id || currentTenantId || null;
        const reqId = ++detailRequestIdRef.current;

        try {
            setLoading(true);
            const data = await laboratorioConferenciaService.buscarExamesParaConferencia({
                protocol: rawTerm,
                status: 'TODOS',
                categoria: targetCategory,
                tenantId: effectiveTenantId,
                offset: 0,
                limit: 25
            });

            if (reqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }

            const compatibleData = (data || []).filter(ex => matchesExamCategory(ex.exameCodigo, targetCategory));
            const groupsArray = buildDirectConferenceGroups(compatibleData);

            if (groupsArray.length === 1) {
                setLoading(false);
                const singleGroup = groupsArray[0];
                setIsEditingProtocol(false);
                openConferenceGroupWithCheck(singleGroup);
            } else if (groupsArray.length > 1) {
                setIsEditingProtocol(false);
                setLoading(false);
                setDisambiguationOptions({
                    title: 'Selecione o protocolo para conferência',
                    subtitle: `Foram encontrados ${groupsArray.length} atendimentos correspondentes a "${rawTerm}" nesta categoria:`,
                    groups: groupsArray
                });
            } else {
                const categoryLabel = targetCategory === LAB_EXAM_CATEGORIES.CITOLOGIA ? 'Citologia' : 'Exames gerais';
                setFeedbackMsg({
                    type: 'error',
                    text: `Protocolo não encontrado ou sem exames de ${categoryLabel} para conferência.`
                });
                setTimeout(() => setFeedbackMsg(null), 3500);
                setLoading(false);
                if (directProtocolRef.current) {
                    directProtocolRef.current.focus();
                    directProtocolRef.current.select();
                }
            }
        } catch (err) {
            if (reqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }
            console.error('Erro na busca direta por protocolo na conferência:', err);
            setFeedbackMsg({ type: 'error', text: 'Erro ao buscar protocolo.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
            setLoading(false);
        }
    };

    const handleDirectPatientCodeSubmit = async () => {
        if (navigatingLockRef.current || loading) return;
        if (!directPatientCodeValue || !directPatientCodeValue.trim()) {
            setIsEditingPatientCode(false);
            return;
        }

        const code = directPatientCodeValue.trim();
        const targetCategory = activeCategoryRef.current;
        const effectiveTenantId = selectedProtocol?.tenant_id || currentTenantId || null;
        const reqId = ++detailRequestIdRef.current;

        try {
            setLoading(true);
            const data = await laboratorioConferenciaService.buscarExamesParaConferencia({
                patientCode: code,
                status: 'TODOS',
                categoria: targetCategory,
                tenantId: effectiveTenantId,
                offset: 0,
                limit: 25
            });

            if (reqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }

            const compatibleData = (data || []).filter(ex => matchesExamCategory(ex.exameCodigo, targetCategory));
            const groupsArray = buildDirectConferenceGroups(compatibleData);

            if (groupsArray.length === 1) {
                setLoading(false);
                const singleGroup = groupsArray[0];
                setIsEditingPatientCode(false);
                openConferenceGroupWithCheck(singleGroup);
            } else if (groupsArray.length > 1) {
                setIsEditingPatientCode(false);
                setLoading(false);
                setDisambiguationOptions({
                    title: 'Selecione o atendimento do paciente',
                    subtitle: `O código de paciente "${code}" possui ${groupsArray.length} atendimentos para conferência nesta categoria:`,
                    groups: groupsArray
                });
            } else {
                const categoryLabel = targetCategory === LAB_EXAM_CATEGORIES.CITOLOGIA ? 'Citologia' : 'Exames gerais';
                setFeedbackMsg({
                    type: 'error',
                    text: `Paciente não encontrado ou sem exames de ${categoryLabel} para conferência.`
                });
                setTimeout(() => setFeedbackMsg(null), 3500);
                setLoading(false);
                if (directPatientCodeRef.current) {
                    directPatientCodeRef.current.focus();
                    directPatientCodeRef.current.select();
                }
            }
        } catch (err) {
            if (reqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }
            console.error('Erro na busca direta por código do paciente na conferência:', err);
            setFeedbackMsg({ type: 'error', text: 'Erro ao buscar paciente.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
            setLoading(false);
        }
    };

    const handleNavigateProtocol = async (direction) => {
        const currentAttendanceId = selectedProtocol?.attendance_id;
        if (!selectedProtocol || !currentAttendanceId || navigatingLockRef.current || loading || loadingDetails || saving || returning || reopeningResult) return;

        navigatingLockRef.current = true;
        setNavigatingDirection(direction);

        const targetCategory = activeCategoryRef.current;
        const effectiveTenantId = selectedProtocol?.tenant_id || currentTenantId || null;
        const navReqId = ++detailRequestIdRef.current;

        try {
            // Navegação sequencial por protocolo independente do filtro visual de status e restrita à categoria ativa
            const vizinho = await laboratorioConferenciaService.getVizinhoConferencia(
                currentAttendanceId,
                direction,
                'TODOS',
                {
                    categoria: targetCategory,
                    tenantId: effectiveTenantId
                }
            );

            if (navReqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }

            if (!vizinho || !vizinho.attendance_id) {
                setFeedbackMsg({
                    type: 'info',
                    text: direction === 'prev'
                        ? 'Não há protocolo anterior na sequência desta categoria.'
                        : 'Fim da sequência de protocolos desta categoria.'
                });
                setTimeout(() => setFeedbackMsg(null), 3000);
                setNavigatingDirection(null);
                navigatingLockRef.current = false;
                return;
            }

            if (editingParam) {
                setPendingAction(() => () =>
                    fetchAndOpenAttendance({
                        attendanceId: vizinho.attendance_id,
                        protocolNumber: vizinho.protocol_number,
                        tenantId: effectiveTenantId,
                        categoryOverride: targetCategory
                    })
                );
                setShowUnsavedModal(true);
                setNavigatingDirection(null);
                navigatingLockRef.current = false;
                return;
            }

            await fetchAndOpenAttendance({
                attendanceId: vizinho.attendance_id,
                protocolNumber: vizinho.protocol_number,
                tenantId: effectiveTenantId,
                categoryOverride: targetCategory
            });
        } catch (error) {
            if (navReqId !== detailRequestIdRef.current || activeCategoryRef.current !== targetCategory) {
                return;
            }
            console.error('Erro ao navegar por protocolo:', error);
            setFeedbackMsg({ type: 'error', text: 'Erro ao navegar. Tente novamente.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
            setNavigatingDirection(null);
            navigatingLockRef.current = false;
            setLoading(false);
        }
    };
    handleNavigateProtocolRef.current = handleNavigateProtocol;

    const handleBackToQueue = () => {
        if (editingParam) {
            setPendingAction(() => handleBackToQueue);
            setShowUnsavedModal(true);
            return;
        }

        detailRequestIdRef.current += 1;
        selectedExamIdRef.current = null;
        navigatingLockRef.current = false;
        setNavigatingDirection(null);
        setLoading(false);
        setIsEditingProtocol(false);
        setIsEditingPatientCode(false);
        setDisambiguationOptions(null);
        setShowRecoletaModal(false);
        setRecoletaModalTarget(null);
        setSelectedProtocol(null);
        setSelectedExam(null);
        setExamDetails([]);
        setEditingParam(null);
    };

    const handleSearchWithCheck = () => {
        if (editingParam) {
            setPendingAction(() => () => handleSearch());
            setShowUnsavedModal(true);
        } else {
            handleSearch();
        }
    };

    const handleOpenRecoletaModal = () => {
        if (!canSolicitarRecoleta || isOperationInProgress || loadingDetails) return;

        const cachedMeta = attendanceExamMetaCacheRef.current.get(selectedExam.id);
        const hasVersion =
            Object.prototype.hasOwnProperty.call(selectedExam, 'collection_version') &&
            selectedExam.collection_version !== undefined;

        setRecoletaModalTarget({
            resultId: selectedExam.id,
            attendanceId: selectedExam.attendance_id || selectedProtocol?.attendance_id || null,
            tenantId: selectedExam.tenant_id || selectedProtocol?.tenant_id || currentTenantId || null,
            protocolNumber: selectedExam.protocolo || selectedProtocol?.protocolo || null,
            attendanceExamId: selectedExam.attendance_exam_id || cachedMeta?.attendance_exam_id || null,
            hasCollectionVersion: hasVersion,
            expectedCollectionVersion: hasVersion ? selectedExam.collection_version : undefined,
            status: selectedExam.status,
            patientName: selectedProtocol?.pacienteNome || selectedExam.pacienteNome || 'Não informado',
            protocolDisplay: formatProtocolDisplay(selectedProtocol?.protocolo || selectedExam.protocolo),
            examCode: selectedExam.exameCodigo || '',
            examName: selectedExam.exameNome || '',
            collectionDate: selectedExam.collection_version > 0 ? (selectedExam.collection_date || null) :
                selectedExam.collection_date ||
                cachedMeta?.collection_date ||
                selectedProtocol?.dataAtendimento ||
                selectedExam.dataAtendimento ||
                null,
            originStage: RECOLETA_ORIGIN_STAGES.CONFERENCIA
        });
        setShowRecoletaModal(true);
    };

    const handleRecoletaSuccess = async (_response, targetSnapshot) => {
        setShowRecoletaModal(false);
        setRecoletaModalTarget(null);
        setFeedbackMsg({
            type: 'success',
            text: 'Solicitação de recoleta registrada com sucesso.'
        });
        setTimeout(() => setFeedbackMsg(null), 5000);

        const targetResultId = targetSnapshot?.resultId;
        const targetAttId = targetSnapshot?.attendanceId;
        const targetCategory = activeCategoryRef.current;
        const effectiveTenantId =
            targetSnapshot?.tenantId || selectedProtocol?.tenant_id || currentTenantId || null;

        if (targetResultId) {
            attendanceExamMetaCacheRef.current.delete(targetResultId);
        }

        if (!targetAttId) return;

        try {
            const freshItems = await laboratorioConferenciaService.buscarExamesParaConferencia({
                attendanceId: targetAttId,
                status: selectedProtocol?.openedDirectly ? 'TODOS' : (searchFilters.status || 'TODOS'),
                categoria: targetCategory,
                tenantId: effectiveTenantId
            });

            if (activeCategoryRef.current !== targetCategory) return;

            const compatibleFresh = (freshItems || []).filter((ex) =>
                matchesExamCategory(ex.exameCodigo, targetCategory)
            );

            setSearchResults((prev) => {
                if (!Array.isArray(prev)) return prev;
                const withoutTargetAtt = prev.filter((ex) => ex.attendance_id !== targetAttId);
                const queueDate = activeQueueFiltersRef.current?.date;
                const queueFresh = recoletaFeatureEnabled && queueDate ? compatibleFresh.filter(ex => ex.collection_date === queueDate) : compatibleFresh;
                const merged = [...withoutTargetAtt, ...queueFresh];
                merged.totalAttendancesReal = prev.totalAttendancesReal;
                return merged;
            });

            if (!selectedProtocol || selectedProtocol.attendance_id !== targetAttId) {
                return;
            }

            const currentSelectedId = selectedExamIdRef.current;
            if (currentSelectedId && currentSelectedId !== targetResultId) {
                setSelectedProtocol((prev) => {
                    if (!prev || prev.attendance_id !== targetAttId) return prev;
                    const currentExamObj = prev.exams?.find((e) => e.id === currentSelectedId);
                    const hasCurrentInFresh = compatibleFresh.some((e) => e.id === currentSelectedId);
                    const nextExams = hasCurrentInFresh
                        ? compatibleFresh.map((e) =>
                            e.id === currentSelectedId && currentExamObj ? currentExamObj : e
                        )
                        : currentExamObj
                            ? [...compatibleFresh, currentExamObj]
                            : compatibleFresh;
                    return { ...prev, exams: nextExams };
                });
                return;
            }

            setEditingParam(null);
            if (compatibleFresh.length === 0) {
                detailRequestIdRef.current += 1;
                selectedExamIdRef.current = null;
                setSelectedProtocol(null);
                setSelectedExam(null);
                setExamDetails([]);
                return;
            }

            setSelectedProtocol((prev) =>
                prev && prev.attendance_id === targetAttId
                    ? { ...prev, exams: compatibleFresh }
                    : prev
            );

            const reloadedSameExam = compatibleFresh.find((e) => e.id === targetResultId);
            const nextPendingExam = compatibleFresh.find((e) => e.status === 'DIGITADO');
            const nextToSelect = reloadedSameExam || nextPendingExam || compatibleFresh[0];
            await handleSelectExam(nextToSelect);
        } catch (err) {
            console.error('[LaboratorioConferencia] Erro ao recarregar após solicitação de recoleta:', err);
        }
    };

    const handleSaveParam = async (param) => {
        if (!canWriteLaboratorio(role)) return;
        if (!editingParam || !selectedExam) return;
        const saveCategory = activeCategoryRef.current;
        if (!matchesExamCategory(selectedExam.exameCodigo, saveCategory)) return;
        
        if (!param.id) {
            setFeedbackMsg({ type: 'error', text: 'Não foi possível identificar o registro deste resultado.' });
            setTimeout(() => setFeedbackMsg(null), 4000);
            return;
        }

        // Parâmetros calculados automaticamente não permitem edição manual
        if (isCalculatedParameter(selectedExam.exameCodigo, param.parameter_code || param.code)) {
            setEditingParam(null);
            return;
        }

        const saveExamId = selectedExam.id;
        const saveReqId = detailRequestIdRef.current;

        try {
            setSaving(true);
            const rawVal = editingParam.value;
            const updatedParam = { ...param, value_id: param.id };
            
            if (typeof rawVal === 'string') {
                const normalizedStr = rawVal.trim().replace(',', '.');
                const parsedNum = Number(normalizedStr);

                if (rawVal.trim() !== '' && !isNaN(parsedNum) && isFinite(parsedNum) && !editingParam.isText) {
                    updatedParam.value_numeric = parsedNum;
                    updatedParam.value_text = null;
                } else {
                    updatedParam.value_text = rawVal;
                    updatedParam.value_numeric = null;
                }
            } else if (rawVal !== null && rawVal !== undefined && !isNaN(rawVal)) {
                updatedParam.value_numeric = Number(rawVal);
                updatedParam.value_text = null;
            } else {
                updatedParam.value_text = rawVal || '';
                updatedParam.value_numeric = null;
            }

            // 1. Atualiza lista com o parâmetro editado
            const nextDetails = examDetails.map(p => p.id === param.id ? { 
                ...p, 
                value_numeric: updatedParam.value_numeric, 
                value_text: updatedParam.value_text 
            } : p);

            // 2. Aplica regras de cálculo centralizadas (HEMO -> HCM, VCM, CHCM; BIL -> BILIRRUBINA_INDIRETA)
            const calculatedDetails = applyExamCalculations(selectedExam.exameCodigo, nextDetails);

            // 3. Monta lista de parâmetros a persistir no banco e normaliza detalhes para estado da tela
            const itemsToSave = [updatedParam];
            const finalDetails = calculatedDetails.map(p => {
                const isCalc = isCalculatedParameter(selectedExam.exameCodigo, p.parameter_code || p.code);
                if (isCalc) {
                    const normalizedNum = normalizeLabNumericInput(p.value_numeric);
                    itemsToSave.push({
                        ...p,
                        value_id: p.id,
                        value_numeric: normalizedNum,
                        value_text: null
                    });
                    return {
                        ...p,
                        value_numeric: normalizedNum,
                        value_text: null
                    };
                }
                return p;
            });
            
            if (recoletaFeatureEnabled) {
                await laboratorioResultadosService.salvarResultadosVersionado(
                    saveExamId, getExpectedCollectionVersion(saveExamId, 'DIGITADO'), itemsToSave
                );
            } else {
                await laboratorioResultadosService.salvarResultados(saveExamId, itemsToSave);
            }
            if (
                activeCategoryRef.current !== saveCategory ||
                selectedExamIdRef.current !== saveExamId ||
                detailRequestIdRef.current !== saveReqId
            ) {
                return;
            }
            
            setExamDetails(finalDetails);
            setEditingParam(null);
            setFeedbackMsg({ type: 'success', text: 'Valor atualizado com sucesso.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
        } catch (error) {
            if (
                activeCategoryRef.current !== saveCategory ||
                selectedExamIdRef.current !== saveExamId ||
                detailRequestIdRef.current !== saveReqId
            ) {
                return;
            }
            console.error('Erro ao salvar parâmetro', error);
            setFeedbackMsg({ type: 'error', text: recoletaFeatureEnabled
                ? (error?.code === '40001'
                    ? 'A coleta foi alterada ou houve conflito de gravação. Recarregue o exame antes de continuar.'
                    : error?.message || 'Não foi possível atualizar o valor.')
                : 'Não foi possível atualizar o valor.' });
        } finally {
            setSaving(false);
        }
    };

    const handleConfirmarConferencia = async () => {
        if (!canWriteLaboratorio(role)) return;
        if (!selectedExam || navigatingLockRef.current || loading || loadingDetails || saving || returning || reopeningResult) return;
        const confirmCategory = activeCategoryRef.current;
        if (!matchesExamCategory(selectedExam.exameCodigo, confirmCategory)) return;
        
        if (editingParam) {
            setPendingAction(() => handleConfirmarConferencia);
            setShowUnsavedModal(true);
            return;
        }

        const confirmedId = selectedExam.id;
        const confirmReqId = detailRequestIdRef.current;

        try {
            setSaving(true);
            const confirmedRow = recoletaFeatureEnabled
                ? await laboratorioConferenciaService.conferirResultadoVersionado(
                    confirmedId, getExpectedCollectionVersion(confirmedId, 'DIGITADO')
                )
                : await laboratorioConferenciaService.confirmarConferencia(confirmedId);
            if (
                activeCategoryRef.current !== confirmCategory ||
                selectedExamIdRef.current !== confirmedId ||
                detailRequestIdRef.current !== confirmReqId
            ) {
                return;
            }
            setFeedbackMsg({ type: 'success', text: 'Exame conferido com sucesso.' });

            const updatedSearchResults = searchFilters.status === 'DIGITADO'
                ? searchResults.filter(ex => ex.id !== confirmedId)
                : searchResults.map(ex =>
                    ex.id === confirmedId
                        ? {
                            ...ex,
                            status: 'LIBERADO',
                            checked_by: confirmedRow?.checked_by || authUser?.id || ex.checked_by,
                            released_by: confirmedRow?.released_by || authUser?.id || ex.released_by,
                            responsible_name: confirmedRow?.responsible_name || ex.responsible_name
                        }
                        : ex
                );
            updatedSearchResults.totalAttendancesReal = searchFilters.status === 'DIGITADO'
                ? new Set(updatedSearchResults.map(f => f.attendance_id || f.protocolo)).size
                : searchResults.totalAttendancesReal;
            setSearchResults(updatedSearchResults);

            const currentProtocolExams = selectedProtocol?.exams || [];
            const remainingExamsInProtocol = currentProtocolExams.filter(
                ex =>
                    ex.id !== confirmedId &&
                    ex.status === 'DIGITADO' &&
                    matchesExamCategory(ex.exameCodigo, confirmCategory)
            );

            if (remainingExamsInProtocol.length > 0) {
                const nextProtocolExams = (searchFilters.status === 'DIGITADO' && !selectedProtocol?.openedDirectly)
                    ? currentProtocolExams.filter(ex => ex.id !== confirmedId)
                    : currentProtocolExams.map(ex =>
                        ex.id === confirmedId
                            ? {
                                ...ex,
                                status: 'LIBERADO',
                                checked_by: confirmedRow?.checked_by || authUser?.id || ex.checked_by,
                                released_by: confirmedRow?.released_by || authUser?.id || ex.released_by,
                                responsible_name: confirmedRow?.responsible_name || ex.responsible_name
                            }
                            : ex
                    );

                setSelectedProtocol(prev => (prev ? { ...prev, exams: nextProtocolExams } : prev));
                const nextExam = remainingExamsInProtocol[0];
                handleSelectExam(nextExam);
            } else {
                detailRequestIdRef.current += 1;
                selectedExamIdRef.current = null;
                setSelectedProtocol(null);
                setSelectedExam(null);
                setExamDetails([]);
            }

            setTimeout(() => {
                setFeedbackMsg(null);
            }, 3000);
        } catch (error) {
            if (
                activeCategoryRef.current !== confirmCategory ||
                selectedExamIdRef.current !== confirmedId ||
                detailRequestIdRef.current !== confirmReqId
            ) {
                return;
            }
            console.error('[Conferência] Erro ao confirmar exame:', error);
            const errorMsg = error?.message || 'Não foi possível confirmar o exame.';
            setFeedbackMsg({ type: 'error', text: errorMsg });
            setTimeout(() => setFeedbackMsg(null), 6000);
        } finally {
            setSaving(false);
        }
    };
    handleConfirmarConferenciaRef.current = handleConfirmarConferencia;

    const isAbnormal = (val_num, min, max) => {
        if (val_num === null || val_num === undefined || val_num === '') return false;
        const num = typeof val_num === 'string' ? parseFloat(val_num.replace(',', '.')) : parseFloat(val_num);
        if (isNaN(num)) return false;
        
        if (min !== null && min !== undefined && num < parseFloat(min)) return 'below';
        if (max !== null && max !== undefined && num > parseFloat(max)) return 'above';
        return 'normal';
    };

    const isHemo = isHemoExam(selectedExam?.exameCodigo);
    const isUri = isUriExam(selectedExam?.exameCodigo);
    const isCitologia = isCitologiaExam(selectedExam?.exameCodigo);

    return (
        <div className="lab-conf-container">
            {/* ============================================================== */}
            {/* ESTADO 1: FILA DE CONFERÊNCIA (Quando nenhum atendimento está aberto) */}
            {/* ============================================================== */}
            {!selectedProtocol ? (
                <>
                    {/* Header da Página */}
                    <header className="lab-conf-header">
                        <div className="lab-conf-title-group">
                            <h1 className="lab-title">
                                <ListChecks size={20} className="text-primary" />
                                Conferência
                            </h1>
                            <p className="lab-subtitle">Revisão técnica dos resultados antes da liberação do laudo</p>
                        </div>
                    </header>

                    {/* Abas de Separação Operacional */}
                    <div className="lab-conf-category-tabs" role="tablist" aria-label="Categoria de exames">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeCategory === LAB_EXAM_CATEGORIES.GERAIS}
                            className={`lab-conf-category-tab ${activeCategory === LAB_EXAM_CATEGORIES.GERAIS ? 'active' : ''}`}
                            onClick={() => handleCategoryTabClick(LAB_EXAM_CATEGORIES.GERAIS)}
                            disabled={isOperationInProgress}
                        >
                            Exames gerais
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA}
                            className={`lab-conf-category-tab ${activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA ? 'active' : ''}`}
                            onClick={() => handleCategoryTabClick(LAB_EXAM_CATEGORIES.CITOLOGIA)}
                            disabled={isOperationInProgress}
                        >
                            Citologia
                        </button>
                    </div>

                    {/* Filtros da Fila - Padrão Resultados */}
                    <div className="lab-filters-card lab-conf-filters-card">
                        <div className="lab-filters-grid lab-conf-filters-grid">
                            <div className="lab-filter-group">
                                <label>{recoletaFeatureEnabled ? 'Data da coleta' : 'Data'}</label>
                                <input 
                                    type="date" 
                                    className="lab-input"
                                    value={searchFilters.date}
                                    onChange={(e) => setSearchFilters({...searchFilters, date: e.target.value})}
                                    onKeyDown={handleFilterKeyDown}
                                />
                            </div>

                            <div className="lab-filter-group">
                                <label>Protocolo</label>
                                <input 
                                    type="text" 
                                    className="lab-input"
                                    placeholder="Ex.: 2026-5513"
                                    value={searchFilters.protocol}
                                    onChange={(e) => setSearchFilters({...searchFilters, protocol: e.target.value})}
                                    onKeyDown={handleFilterKeyDown}
                                />
                            </div>

                            <div className="lab-filter-group">
                                <label>Paciente</label>
                                <input 
                                    type="text" 
                                    className="lab-input"
                                    placeholder="Nome do paciente..."
                                    value={searchFilters.patient}
                                    onChange={(e) => setSearchFilters({...searchFilters, patient: e.target.value})}
                                    onKeyDown={handleFilterKeyDown}
                                />
                            </div>

                            <div className="lab-filter-group">
                                <label>Cód. Paciente</label>
                                <input 
                                    type="text" 
                                    className="lab-input"
                                    placeholder="Cód. legado"
                                    value={searchFilters.patientCode}
                                    onChange={(e) => {
                                        const onlyNums = e.target.value.replace(/\D/g, '');
                                        setSearchFilters({...searchFilters, patientCode: onlyNums});
                                    }}
                                    onKeyDown={handleFilterKeyDown}
                                />
                            </div>

                            <div className="lab-filter-group">
                                <label>Origem</label>
                                <select 
                                    className="lab-select"
                                    value={searchFilters.attendance_origin}
                                    onChange={(e) => setSearchFilters({...searchFilters, attendance_origin: e.target.value})}
                                >
                                    <option value="">Todos</option>
                                    {ATTENDANCE_ORIGINS.map(origin => (
                                        <option key={origin.value} value={origin.value}>{origin.label}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="lab-filter-group">
                                <label>Status</label>
                                <select 
                                    className="lab-select"
                                    value={searchFilters.status}
                                    onChange={(e) => setSearchFilters({...searchFilters, status: e.target.value})}
                                >
                                    <option value="DIGITADO">Aguardando conferência</option>
                                    <option value="LIBERADO">Liberados</option>
                                    <option value="TODOS">Todos</option>
                                </select>
                            </div>

                            <div className="lab-filter-group lab-filter-actions">
                                <label className="filter-label-spacer" aria-hidden="true">Ação</label>
                                <button 
                                    className="lab-btn lab-btn-primary" 
                                    style={{ width: '100%', justifyContent: 'center' }}
                                    onClick={() => handleSearchWithCheck()} 
                                    disabled={loading}
                                >
                                    {loading ? <Loader2 className="animate-spin" size={16} /> : <Search size={16} />}
                                    Buscar
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Fila de Atendimentos */}
                    <div className="lab-conf-queue-view">
                        <div className="lab-conf-queue-topbar">
                            <div className="lab-conf-queue-title-box">
                                <h3 className="lab-conf-queue-title">
                                    {searchFilters.status === 'DIGITADO' ? 'Atendimentos para Conferência' : 
                                     searchFilters.status === 'LIBERADO' ? 'Atendimentos Liberados' : 
                                     'Todos os Atendimentos'}
                                </h3>
                                {(() => {
                                    const hasLocalFilter = Boolean(localSearch.trim());
                                    const knownTotal = !hasLocalFilter && !queueHasMore
                                        ? (searchResults.totalAttendancesReal ?? groupedProtocols.length)
                                        : groupedProtocols.length;
                                    const examsLabel = filteredResults.length === 1
                                        ? (searchFilters.status === 'DIGITADO' ? 'exame pendente' : searchFilters.status === 'LIBERADO' ? 'exame liberado' : 'exame')
                                        : (searchFilters.status === 'DIGITADO' ? 'exames pendentes' : searchFilters.status === 'LIBERADO' ? 'exames liberados' : 'exames');

                                    return (
                                        <span className="lab-conf-queue-count-badge">
                                            {queueHasMore && !hasLocalFilter ? (
                                                <>
                                                    {displayedProtocols.length} {displayedProtocols.length === 1 ? 'atendimento carregado' : 'atendimentos carregados'} • {filteredResults.length} {examsLabel}
                                                </>
                                            ) : (
                                                <>
                                                    {knownTotal} {knownTotal === 1 ? 'atendimento' : 'atendimentos'} • {filteredResults.length} {examsLabel}
                                                    {groupedProtocols.length > displayedProtocols.length && (
                                                        <span className="lab-conf-queue-loaded-tag">
                                                            ({displayedProtocols.length} visíveis)
                                                        </span>
                                                    )}
                                                </>
                                            )}
                                        </span>
                                    );
                                })()}
                            </div>

                            <div className="lab-conf-queue-search-box">
                                <Search size={14} className="lab-conf-queue-search-icon" />
                                <input 
                                    type="text" 
                                    className="lab-conf-queue-search-input"
                                    placeholder="Filtrar nesta fila (paciente, código, protocolo)..." 
                                    value={localSearch}
                                    onChange={(e) => setLocalSearch(e.target.value)}
                                />
                            </div>
                        </div>

                        <div 
                            className="lab-conf-queue-list-scroll" 
                            ref={queueListRef}
                            onScroll={handleQueueScroll}
                        >
                            {loading ? (
                                <div className="lab-conf-empty">
                                    <Loader2 size={26} className="spin text-primary" />
                                    <p>Carregando fila de exames...</p>
                                </div>
                            ) : groupedProtocols.length === 0 ? (
                                <div className="lab-conf-empty">
                                    <Activity size={36} className="lab-conf-empty-icon" />
                                    <h3>{searchFilters.status === 'DIGITADO' ? 'Nenhum exame pendente de conferência' : 'Nenhum exame encontrado'}</h3>
                                    <p>Não foram encontrados atendimentos para os filtros aplicados.</p>
                                </div>
                            ) : (
                                <div className="lab-conf-queue-cards-wrapper">
                                    {displayedProtocols.map((group) => {
                                        const totalExames = group.exams.length;
                                        const liberadosCount = group.exams.filter(e => e.status === 'LIBERADO').length;
                                        const pendentesCount = totalExames - liberadosCount;
                                        const isAllLiberados = pendentesCount === 0 && liberadosCount > 0;
                                        const displayProtocolo = formatProtocolDisplay(group.protocolo);
                                        return (
                                            <div 
                                                key={group.attendance_id || group.protocolo} 
                                                className="lab-card lab-conf-attendance-card"
                                                onClick={() => handleOpenConference(group)}
                                            >
                                                {/* Linha Superior: Nome do Paciente (Esq) + Badges e Botão (Dir) */}
                                                <div className="lab-conf-card-top-row">
                                                    <strong 
                                                        title={group.pacienteNome} 
                                                        className="lab-conf-card-patient-name"
                                                    >
                                                        {group.pacienteNome}
                                                    </strong>

                                                    <div className="lab-conf-card-right-group">
                                                        <span className="lab-conf-card-badge primary-protocol">
                                                            Protocolo: {displayProtocolo}
                                                        </span>
                                                        <span className="lab-conf-card-badge secondary-code">
                                                            Cód. Paciente: {group.pacienteCode || 'N/I'}
                                                        </span>
                                                        <span className="lab-conf-card-badge">
                                                            {recoletaFeatureEnabled ? 'Atendimento original:' : 'Data:'} {group.dataAtendimento}
                                                        </span>
                                                        <button 
                                                            type="button"
                                                            className="lab-btn lab-btn-primary lab-conf-btn-open-attendance" 
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                handleOpenConference(group);
                                                            }}
                                                            title="Abrir conferência dos exames deste atendimento"
                                                        >
                                                            <Activity size={16} /> Abrir Conferência
                                                        </button>
                                                    </div>
                                                </div>

                                                {/* Linha Inferior: Informações Demográficas/Clínicas (Esq) + Resumo dos Exames (Dir, abaixo do botão) */}
                                                <div className="lab-conf-card-bottom-row">
                                                    <div className="lab-conf-card-patient-details">
                                                        <span className="lab-conf-info-item">
                                                            <User size={14} className="lab-conf-info-icon" />
                                                            Idade: <strong>{group.pacienteIdade || 'Não informada'}</strong>
                                                        </span>
                                                        <span className="lab-conf-info-item">
                                                            Sexo: <strong>{group.pacienteSexo || 'Não informado'}</strong>
                                                        </span>
                                                        <span className="lab-conf-info-item">
                                                            Origem: <strong>{formatAttendanceOrigin(group.attendance_origin) || 'Não informada'}</strong>
                                                        </span>
                                                        {group.medico && (
                                                            <span className="lab-conf-info-item">
                                                                Médico: <strong>Dr(a) {group.medico}</strong>
                                                            </span>
                                                        )}
                                                        <span className="lab-conf-info-item">
                                                            CPF: <strong>{formatCpf(group.pacienteCpf)}</strong>
                                                        </span>
                                                        {group.pacienteCns && (
                                                            <span className="lab-conf-info-item">
                                                                CNS: <strong>{group.pacienteCns}</strong>
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="lab-conf-card-exams-summary">
                                                        <span className="lab-conf-info-item lab-conf-info-exams">
                                                            Exames: <strong>{totalExames}</strong>{' '}
                                                            {isAllLiberados ? (
                                                                <span style={{ color: '#16a34a', fontWeight: 600 }}>
                                                                    ({liberadosCount} {liberadosCount === 1 ? 'liberado' : 'liberados'})
                                                                </span>
                                                            ) : (
                                                                <span className="lab-conf-exams-pending-text">
                                                                    ({pendentesCount} {pendentesCount === 1 ? 'pendente' : 'pendentes'})
                                                                </span>
                                                            )}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}

                                    {(displayedCount < groupedProtocols.length || queueHasMore) ? (
                                        <div ref={sentinelRef} className="lab-conf-load-more-indicator">
                                            <Loader2 size={16} className="spin text-primary" />
                                            <span>
                                                {loadingMoreQueue
                                                    ? `Carregando mais atendimentos (${displayedProtocols.length} carregados)...`
                                                    : `Role para carregar mais atendimentos (${displayedProtocols.length} exibidos)...`}
                                            </span>
                                        </div>
                                    ) : (
                                        groupedProtocols.length > PAGE_SIZE && (
                                            <div className="lab-conf-load-finished-indicator">
                                                Todos os atendimentos foram carregados ({groupedProtocols.length}).
                                            </div>
                                        )
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </>
            ) : (
                /* ============================================================== */
                /* ESTADO 2: MODO DE CONFERÊNCIA DO ATENDIMENTO (Área Ampla)     */
                /* ============================================================== */
                <div className="lab-conf-conference-view">
                    {/* Cabeçalho Compacto e Organizado do Atendimento */}
                    <div className="lab-conf-conference-header">
                        <div className="lab-conf-top-action-bar">
                            <div className="lab-conf-patient-identity">
                                <button 
                                    className="lab-conf-btn-back"
                                    onClick={handleBackToQueue}
                                    title="Voltar para a fila de atendimentos"
                                >
                                    <ArrowLeft size={14} />
                                    Voltar para fila
                                </button>
                                {isEditingProtocol ? (
                                    <input
                                        ref={directProtocolRef}
                                        type="text"
                                        placeholder="Ex.: 2026-5513"
                                        value={directProtocolValue}
                                        onChange={(e) => setDirectProtocolValue(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                handleDirectProtocolSubmit();
                                            } else if (e.key === 'Escape') {
                                                e.preventDefault();
                                                setIsEditingProtocol(false);
                                            }
                                        }}
                                        onBlur={() => setIsEditingProtocol(false)}
                                        style={{
                                            width: '125px',
                                            height: '28px',
                                            padding: '0 0.45rem',
                                            fontSize: '0.78rem',
                                            fontWeight: 700,
                                            color: '#1d4ed8',
                                            background: '#ffffff',
                                            border: '1px solid #3b82f6',
                                            borderRadius: '4px',
                                            outline: 'none'
                                        }}
                                    />
                                ) : (
                                    <span
                                        className="lab-conf-patient-code-tag"
                                        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.28rem' }}
                                        onClick={() => {
                                            setDirectProtocolValue(formatProtocolDisplay(selectedProtocol.protocolo, ''));
                                            setIsEditingPatientCode(false);
                                            setIsEditingProtocol(true);
                                            setTimeout(() => {
                                                if (directProtocolRef.current) {
                                                    directProtocolRef.current.focus();
                                                    directProtocolRef.current.select();
                                                }
                                            }, 10);
                                        }}
                                        title="Clique para buscar ou ir diretamente a outro protocolo (ex.: 2026-5513 ou 5513)"
                                    >
                                        PROTOCOLO {formatProtocolDisplay(selectedProtocol.protocolo)}
                                        <Edit2 size={11} style={{ opacity: 0.75 }} />
                                    </span>
                                )}
                                <span className="lab-conf-patient-fullname" title={selectedProtocol.isTransitioning ? 'Carregando atendimento...' : selectedProtocol.pacienteNome}>
                                    {selectedProtocol.isTransitioning ? 'Carregando atendimento...' : selectedProtocol.pacienteNome}
                                </span>
                            </div>

                            <div className="lab-conf-header-actions">
                                {feedbackMsg && (
                                    <div className={`lab-conf-feedback-inline ${feedbackMsg.type}`}>
                                        {feedbackMsg.text}
                                    </div>
                                )}
                                {selectedProtocol.isTransitioning && (
                                    <span style={{ fontSize: '0.76rem', color: '#2563eb', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                                        <Loader2 size={13} className="spin" />
                                        Carregando protocolo...
                                    </span>
                                )}
                                {!selectedProtocol.isTransitioning && canWriteLaboratorio(role) && selectedExam?.status !== 'LIBERADO' && (
                                    <button 
                                        className="lab-conf-btn-confirm" 
                                        onClick={handleConfirmarConferencia} 
                                        disabled={saving || returning || !selectedExam || Boolean(navigatingDirection)}
                                        title="Confirmar conferência deste exame (Ctrl + Enter)"
                                    >
                                        {saving ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
                                        {saving ? 'Confirmando...' : 'Confirmar'}
                                    </button>
                                )}
                                {!selectedProtocol.isTransitioning && selectedExam?.status === 'LIBERADO' && canSeeReopenButton && (
                                    <button
                                        type="button"
                                        className="lab-conf-btn-reopen"
                                        onClick={handleOpenReopenModal}
                                        disabled={reopeningResult || saving || returning || Boolean(navigatingDirection) || !isOwnerOfReleasedResult}
                                        title={!isOwnerOfReleasedResult ? "Somente o biomédico que conferiu este resultado pode corrigi-lo." : "Reabrir este exame para correção e nova conferência"}
                                        style={!isOwnerOfReleasedResult ? { opacity: 0.6, cursor: 'not-allowed' } : {}}
                                    >
                                        {reopeningResult ? <Loader2 className="spin" size={14} /> : <RotateCcw size={14} />}
                                        Corrigir resultado
                                    </button>
                                )}
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                                    <button 
                                        type="button"
                                        className="lab-btn" 
                                        style={{
                                            padding: '0.4rem',
                                            border: navigatingDirection === 'prev' ? '1px solid #93c5fd' : '1px solid #e2e8f0',
                                            background: navigatingDirection === 'prev' ? '#eff6ff' : '#fff',
                                            borderRadius: '6px',
                                            color: navigatingDirection === 'prev' ? '#2563eb' : '#334155',
                                            cursor: (loading || loadingDetails || saving || returning || Boolean(navigatingDirection) || !selectedProtocol?.attendance_id) ? 'not-allowed' : 'pointer'
                                        }}
                                        onClick={() => handleNavigateProtocol('prev')}
                                        disabled={loading || loadingDetails || saving || returning || Boolean(navigatingDirection) || !selectedProtocol?.attendance_id}
                                        title="Protocolo anterior"
                                    >
                                        {navigatingDirection === 'prev' ? <Loader2 size={16} className="spin" /> : <ChevronLeft size={16} />}
                                    </button>
                                    <button 
                                        type="button"
                                        className="lab-btn" 
                                        style={{
                                            padding: '0.4rem',
                                            border: navigatingDirection === 'next' ? '1px solid #93c5fd' : '1px solid #e2e8f0',
                                            background: navigatingDirection === 'next' ? '#eff6ff' : '#fff',
                                            borderRadius: '6px',
                                            color: navigatingDirection === 'next' ? '#2563eb' : '#334155',
                                            cursor: (loading || loadingDetails || saving || returning || Boolean(navigatingDirection) || !selectedProtocol?.attendance_id) ? 'not-allowed' : 'pointer'
                                        }}
                                        onClick={() => handleNavigateProtocol('next')}
                                        disabled={loading || loadingDetails || saving || returning || Boolean(navigatingDirection) || !selectedProtocol?.attendance_id}
                                        title="Próximo protocolo"
                                    >
                                        {navigatingDirection === 'next' ? <Loader2 size={16} className="spin" /> : <ChevronRight size={16} />}
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Linha 2 de Metadados Clínicos (Ocultada durante transição para nunca misturar metadados do paciente anterior) */}
                        {!selectedProtocol.isTransitioning && (
                        <div className="lab-conf-patient-row-meta">
                            <span className="lab-conf-meta-item">
                                <strong>Cód. Paciente:</strong>{' '}
                                {isEditingPatientCode ? (
                                    <input
                                        ref={directPatientCodeRef}
                                        type="text"
                                        placeholder="Cód. legado"
                                        value={directPatientCodeValue}
                                        onChange={(e) => setDirectPatientCodeValue(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                handleDirectPatientCodeSubmit();
                                            } else if (e.key === 'Escape') {
                                                e.preventDefault();
                                                setIsEditingPatientCode(false);
                                            }
                                        }}
                                        onBlur={() => setIsEditingPatientCode(false)}
                                        style={{
                                            width: '72px',
                                            padding: '0.05rem 0.3rem',
                                            fontSize: '0.74rem',
                                            border: '1px solid #cbd5e1',
                                            borderRadius: '4px',
                                            outline: 'none'
                                        }}
                                    />
                                ) : (
                                    <span
                                        style={{ cursor: 'pointer', padding: '0 0.2rem', borderRadius: '3px' }}
                                        onClick={() => {
                                            setDirectPatientCodeValue(selectedProtocol.pacienteCode || '');
                                            setIsEditingProtocol(false);
                                            setIsEditingPatientCode(true);
                                            setTimeout(() => {
                                                if (directPatientCodeRef.current) {
                                                    directPatientCodeRef.current.focus();
                                                    directPatientCodeRef.current.select();
                                                }
                                            }, 10);
                                        }}
                                        title="Busca alternativa pelo código legado do paciente"
                                    >
                                        {selectedProtocol.pacienteCode || 'N/I'}
                                    </span>
                                )}
                            </span>
                            <span className="lab-conf-meta-dot">•</span>
                            <span className="lab-conf-meta-item"><strong>Data:</strong> {selectedProtocol.dataAtendimento || 'N/I'}</span>
                            <span className="lab-conf-meta-dot">•</span>
                            <span className="lab-conf-meta-item">{selectedProtocol.pacienteIdade || 'Idade N/I'}</span>
                            <span className="lab-conf-meta-dot">•</span>
                            <span className="lab-conf-meta-item">{selectedProtocol.pacienteSexo || 'Sexo N/I'}</span>
                            <span className="lab-conf-meta-dot">•</span>
                            <span className="lab-conf-meta-item"><strong>Origem:</strong> {formatAttendanceOrigin(selectedProtocol.attendance_origin)}</span>
                            <span className="lab-conf-meta-dot">•</span>
                            <span className="lab-conf-meta-item"><strong>Médico:</strong> {selectedProtocol.medico || 'Não informado'}</span>
                            {selectedExam?.status === 'LIBERADO' && selectedExam?.responsible_name && (
                                <>
                                    <span className="lab-conf-meta-dot">•</span>
                                    <span className="lab-conf-meta-item"><strong>Conferido por:</strong> {selectedExam.responsible_name}</span>
                                </>
                            )}
                            {selectedProtocol.pacienteCpf && (
                                <>
                                    <span className="lab-conf-meta-dot">•</span>
                                    <span className="lab-conf-meta-item"><strong>CPF:</strong> {formatCpf(selectedProtocol.pacienteCpf)}</span>
                                </>
                            )}
                            {selectedProtocol.pacienteCns && selectedProtocol.pacienteCns !== '---' && (
                                <>
                                    <span className="lab-conf-meta-dot">•</span>
                                    <span className="lab-conf-meta-item"><strong>CNS:</strong> {selectedProtocol.pacienteCns}</span>
                                </>
                            )}
                        </div>
                        )}
                    </div>

                    {/* Faixa de Abas dos Exames (Largura Completa) */}
                    {!selectedProtocol.isTransitioning && (
                    <div className="lab-conf-tabs-strip">
                        {tabScrollState.hasOverflow && tabScrollState.canScrollLeft && (
                            <button 
                                type="button" 
                                className="lab-conf-tab-nav-btn" 
                                onClick={() => handleScrollTabs(-1)}
                                title="Rolar exames para a esquerda"
                            >
                                <ChevronLeft size={14} />
                            </button>
                        )}

                        <div className="lab-conf-tabs-scroll" ref={examTabsRef}>
                            {selectedProtocol.exams.map(ex => {
                                const isActive = selectedExam?.id === ex.id;
                                return (
                                    <button 
                                        key={ex.id}
                                        ref={isActive ? activeExamTabRef : null}
                                        className={`lab-conf-tab-btn ${isActive ? 'active' : ''}`}
                                        onClick={() => handleSelectExamWithCheck(ex)}
                                    >
                                        {ex.exameCodigo}
                                    </button>
                                );
                            })}
                        </div>

                        {tabScrollState.hasOverflow && tabScrollState.canScrollRight && (
                            <button 
                                type="button" 
                                className="lab-conf-tab-nav-btn" 
                                onClick={() => handleScrollTabs(1)}
                                title="Rolar exames para a direita"
                            >
                                <ChevronRight size={14} />
                            </button>
                        )}
                    </div>
                    )}

                    {/* Sub-cabeçalho do Exame */}
                    {!selectedProtocol.isTransitioning && selectedExam && (
                        <div className="lab-conf-exam-subbar">
                            <div className="lab-conf-exam-title-box">
                                <span className="lab-conf-exam-name">
                                    {selectedExam.exameCodigo} — {selectedExam.exameNome}
                                    {recoletaFeatureEnabled && selectedExam.collection_version > 0 && <small> · Recoleta {selectedExam.collection_version} — {selectedExam.collection_date ? selectedExam.collection_date.split('-').reverse().join('/') : 'Data indisponível'}</small>}
                                </span>
                                <span className="lab-conf-exam-metainfo">
                                    (Material: {selectedExam.exameMaterial || 'Não inf.'} • Método: {selectedExam.exameMetodo || 'Não inf.'})
                                </span>
                            </div>
                            {canSolicitarRecoleta ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <button
                                        type="button"
                                        onClick={handleOpenRecoletaModal}
                                        disabled={isOperationInProgress || loadingDetails || Boolean(navigatingDirection)}
                                        style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '0.32rem',
                                            padding: '0.26rem 0.6rem',
                                            fontSize: '0.76rem',
                                            fontWeight: 500,
                                            color: '#475569',
                                            background: '#ffffff',
                                            border: '1px solid #cbd5e1',
                                            borderRadius: '6px',
                                            cursor: (isOperationInProgress || loadingDetails || Boolean(navigatingDirection)) ? 'not-allowed' : 'pointer',
                                            whiteSpace: 'nowrap'
                                        }}
                                        title="Solicitar nova coleta para este exame"
                                    >
                                        <RotateCcw size={12} />
                                        Solicitar recoleta
                                    </button>
                                    <span className="lab-conf-status-tag digitado">
                                        {selectedExam.status}
                                    </span>
                                </div>
                            ) : (
                                <span className="lab-conf-status-tag digitado">
                                    {selectedExam.status}
                                </span>
                            )}
                        </div>
                    )}

                    {/* Área do Corpo / Revisão (Largura Completa) */}
                    <div className="lab-conf-body">
                        {selectedProtocol.isTransitioning ? (
                            <div className="lab-conf-empty">
                                <Loader2 size={26} className="spin text-primary" />
                                <p>
                                    Carregando exames do protocolo{' '}
                                    <strong>{formatProtocolDisplay(selectedProtocol.protocolo)}</strong>...
                                </p>
                            </div>
                        ) : navigatingDirection ? (
                            <div className="lab-conf-empty">
                                <Loader2 size={24} className="spin text-primary" />
                                <p>Localizando atendimento...</p>
                            </div>
                        ) : loadingDetails ? (
                            <div className="lab-conf-empty">
                                <Loader2 size={24} className="spin text-primary" />
                                <p>Carregando parâmetros do exame...</p>
                            </div>
                        ) : examDetails.length === 0 ? (
                            <div className="lab-conf-empty">
                                <p>Nenhum parâmetro encontrado para este exame.</p>
                            </div>
                        ) : isHemo ? (
                            <HemoExamView 
                                examDetails={examDetails}
                                selectedExam={selectedExam}
                                selectedProtocol={selectedProtocol}
                                editingParam={editingParam}
                                setEditingParam={setEditingParam}
                                handleSaveParam={handleSaveParam}
                                saving={saving}
                                isAbnormal={isAbnormal}
                                canWrite={canWriteLaboratorio(role) && selectedExam?.status !== 'LIBERADO'}
                            />
                        ) : isUri ? (
                            <UriExamView 
                                examDetails={examDetails}
                                selectedExam={selectedExam}
                                selectedProtocol={selectedProtocol}
                                editingParam={editingParam}
                                setEditingParam={setEditingParam}
                                handleSaveParam={handleSaveParam}
                                saving={saving}
                                isAbnormal={isAbnormal}
                                canWrite={canWriteLaboratorio(role) && selectedExam?.status !== 'LIBERADO'}
                            />
                        ) : isCitologia ? (
                            <CitologiaExamView
                                examDetails={examDetails}
                                selectedExam={selectedExam}
                                editingParam={editingParam}
                                setEditingParam={setEditingParam}
                                handleSaveParam={handleSaveParam}
                                saving={saving}
                                canWrite={canWriteLaboratorio(role) && selectedExam?.status !== 'LIBERADO'}
                            />
                        ) : (
                            <SimpleExamView 
                                examDetails={examDetails}
                                selectedExam={selectedExam}
                                editingParam={editingParam}
                                setEditingParam={setEditingParam}
                                handleSaveParam={handleSaveParam}
                                saving={saving}
                                isAbnormal={isAbnormal}
                                canWrite={canWriteLaboratorio(role) && selectedExam?.status !== 'LIBERADO'}
                            />
                        )}
                    </div>
                </div>
            )}

            {/* Modal de seleção para buscas com múltiplos atendimentos correspondentes */}
            {disambiguationOptions && (
                <div className="unsaved-result-modal-overlay" role="dialog" aria-modal="true">
                    <div className="unsaved-result-modal" style={{ maxWidth: '620px', width: '92%' }}>
                        <div className="unsaved-result-modal-header" style={{ justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: '10px' }}>
                            <div>
                                <h2 className="unsaved-result-modal-title" style={{ fontSize: '1.05rem' }}>
                                    {disambiguationOptions.title}
                                </h2>
                                <p className="unsaved-result-modal-subtitle" style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>
                                    {disambiguationOptions.subtitle}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setDisambiguationOptions(null)}
                                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b', padding: '4px' }}
                                title="Fechar"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="unsaved-result-modal-body" style={{ maxHeight: '340px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.55rem', padding: '0.25rem 0' }}>
                            {(disambiguationOptions.groups || []).map((grp) => {
                                const totalEx = grp.exams?.length || 0;
                                const pendEx = (grp.exams || []).filter(e => e.status === 'DIGITADO').length;
                                return (
                                    <div
                                        key={grp.attendance_id || grp.protocolo}
                                        onClick={() => openConferenceGroupWithCheck(grp)}
                                        style={{
                                            display: 'flex',
                                            justifyContent: 'space-between',
                                            alignItems: 'center',
                                            gap: '0.75rem',
                                            padding: '0.7rem 0.9rem',
                                            border: '1px solid #e2e8f0',
                                            borderRadius: '8px',
                                            background: '#f8fafc',
                                            cursor: 'pointer'
                                        }}
                                        onMouseEnter={(e) => { e.currentTarget.style.borderColor = '#3b82f6'; e.currentTarget.style.background = '#eff6ff'; }}
                                        onMouseLeave={(e) => { e.currentTarget.style.borderColor = '#e2e8f0'; e.currentTarget.style.background = '#f8fafc'; }}
                                    >
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', minWidth: 0 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                                <span style={{ fontWeight: 700, color: '#1d4ed8', fontSize: '0.92rem' }}>
                                                    Protocolo {formatProtocolDisplay(grp.protocolo)}
                                                </span>
                                                {grp.dataAtendimento && (
                                                    <span style={{ fontSize: '0.78rem', color: '#475569', background: '#fff', padding: '0.1rem 0.45rem', borderRadius: '12px', border: '1px solid #cbd5e1' }}>
                                                        {grp.dataAtendimento}
                                                    </span>
                                                )}
                                                <span style={{ fontSize: '0.76rem', color: '#64748b' }}>
                                                    Cód. Paciente: {grp.pacienteCode || 'N/I'}
                                                </span>
                                            </div>
                                            <span style={{ fontWeight: 600, color: '#0f172a', fontSize: '0.88rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                {grp.pacienteNome}
                                            </span>
                                            <span style={{ fontSize: '0.76rem', color: '#64748b' }}>
                                                Origem: {formatAttendanceOrigin(grp.attendance_origin)} • Exames: {totalEx} ({pendEx} aguardando conferência)
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            className="lab-btn lab-btn-primary"
                                            style={{ padding: '0.35rem 0.75rem', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                openConferenceGroupWithCheck(grp);
                                            }}
                                        >
                                            Selecionar
                                        </button>
                                    </div>
                                );
                            })}
                        </div>

                        <div className="unsaved-result-modal-footer" style={{ marginTop: '12px' }}>
                            <button
                                type="button"
                                className="unsaved-btn-neutral"
                                onClick={() => setDisambiguationOptions(null)}
                            >
                                Cancelar
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal Alteração Não Salva */}
            {showUnsavedModal && (
                <div className="unsaved-result-modal-overlay" role="dialog" aria-modal="true">
                    <div className="unsaved-result-modal" style={{ maxWidth: '440px' }}>
                        <div className="unsaved-result-modal-header" style={{ paddingBottom: '10px' }}>
                            <div className="unsaved-result-modal-icon" style={{ background: '#fef3c7', color: '#d97706' }}>
                                <AlertTriangle size={22} />
                            </div>
                            <div>
                                <h2 className="unsaved-result-modal-title" style={{ fontSize: '1.05rem' }}>Alteração não salva</h2>
                                <p className="unsaved-result-modal-subtitle" style={{ fontSize: '0.82rem' }}>
                                    Existe uma edição de parâmetro pendente. Deseja descartar a edição para continuar?
                                </p>
                            </div>
                        </div>
                        <div className="unsaved-result-modal-footer" style={{ marginTop: '12px' }}>
                            <button className="unsaved-btn-neutral" onClick={() => {
                                setShowUnsavedModal(false);
                                setPendingAction(null);
                            }}>Continuar editando</button>
                            <button className="lab-btn-danger" style={{ height: '38px', padding: '0 16px', borderRadius: '6px', border: 'none', background: '#ef4444', color: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: '0.84rem' }} onClick={() => {
                                setShowUnsavedModal(false);
                                setEditingParam(null);
                                if (pendingAction) {
                                    pendingAction();
                                    setPendingAction(null);
                                }
                            }}>
                                Descartar alteração
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal de Reabertura de Resultado (Correção) */}
            {showReopenModal && (
                <div className="unsaved-result-modal-overlay" role="dialog" aria-modal="true">
                    <div className="unsaved-result-modal">
                        <div className="unsaved-result-modal-header">
                            <div className="unsaved-result-modal-icon" style={{ color: '#b45309', background: '#fef3c7' }}>
                                <RotateCcw size={24} />
                            </div>
                            <div>
                                <h2 id="reopen-result-modal-title" className="unsaved-result-modal-title">
                                    Corrigir resultado liberado
                                </h2>
                                <p className="unsaved-result-modal-subtitle">
                                    {selectedExam?.exameCodigo} — {selectedExam?.exameNome}
                                </p>
                            </div>
                        </div>

                        <div className="unsaved-result-modal-body" style={{ lineHeight: 1.5 }}>
                            Os valores atuais serão preservados. O exame voltará para <strong>DIGITADO</strong>,
                            ficará disponível para correção e precisará ser conferido e liberado novamente pelo biomédico.
                        </div>

                        <div className="unsaved-result-modal-footer">
                            <button
                                type="button"
                                className="unsaved-btn-neutral"
                                onClick={() => setShowReopenModal(false)}
                                disabled={reopeningResult}
                            >
                                Cancelar
                            </button>
                            <button
                                type="button"
                                className="lab-btn-danger"
                                style={{ background: '#d97706', color: '#fff', border: 'none', fontWeight: 600, padding: '0 1.2rem', borderRadius: '6px', cursor: 'pointer' }}
                                onClick={handleConfirmReopen}
                                disabled={reopeningResult}
                            >
                                {reopeningResult ? <Loader2 className="animate-spin" size={16} /> : 'Sim, reabrir para correção'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {recoletaFeatureEnabled && (
                <ModalSolicitarRecoleta
                    isOpen={showRecoletaModal}
                    target={recoletaModalTarget}
                    onClose={() => {
                        setShowRecoletaModal(false);
                        setRecoletaModalTarget(null);
                    }}
                    onSuccess={handleRecoletaSuccess}
                />
            )}
        </div>
    );
};

/* ==========================================================================
   SUB-COMPONENTE: EXAMES SIMPLES (Grade 4 Colunas com Geometria Travada)
   ========================================================================== */
const SimpleExamView = ({ examDetails, selectedExam, editingParam, setEditingParam, handleSaveParam, saving, isAbnormal, canWrite }) => {
    return (
        <div className="conf-simple-card">
            {/* Header da Grade Compartilhada */}
            <div className="conf-simple-grid-header">
                <div className="conf-simple-th col-param">PARÂMETRO</div>
                <div className="conf-simple-th col-result">RESULTADO</div>
                <div className="conf-simple-th col-ref">VALOR DE REFERÊNCIA</div>
                <div className="conf-simple-th col-action">AÇÃO</div>
            </div>

            {/* Linhas da Grade Compartilhada */}
            <div className="conf-simple-grid-body">
                {examDetails.map((param) => {
                    const displayValue = formatLabValue(
                        param.parameter_code || param.code,
                        param.result_type,
                        param.value_numeric,
                        param.value_text,
                        selectedExam?.exameCodigo,
                        param.parameter_name
                    );
                    const rawParamValue = param.value_text !== null && param.value_text !== undefined 
                        ? param.value_text 
                        : (param.value_numeric !== null && param.value_numeric !== undefined ? String(param.value_numeric) : (displayValue || ''));
                    
                    const abnormalStatus = isAbnormal(param.value_numeric, param.min_value, param.max_value);
                    const isCalc = isCalculatedParameter(selectedExam?.exameCodigo, param.parameter_code || param.code);
                    const isEditing = editingParam?.id === param.id && !isCalc;

                    let refDisplay = param.reference_text;
                    if (!refDisplay && (param.min_value !== null || param.max_value !== null)) {
                        refDisplay = `${param.min_value !== null ? String(param.min_value).replace('.', ',') : '0'} a ${param.max_value !== null ? String(param.max_value).replace('.', ',') : '∞'}`;
                    }
                    if (!refDisplay) refDisplay = 'Não cadastrada';

                    return (
                        <div key={param.id} className="conf-simple-grid-row">
                            {/* PARÂMETRO */}
                            <div className="conf-simple-td col-param">
                                <span className="conf-param-name">
                                    {param.parameter_name || param.parameter_code}
                                </span>
                                {param.observation && (
                                    <div className="conf-param-obs-sub">
                                        Obs: {param.observation}
                                    </div>
                                )}
                            </div>

                            {/* RESULTADO (220px fixo, cabeçalho centralizado, grid interno 90px + auto) */}
                            <div className="conf-simple-td col-result">
                                {isEditing ? (
                                    <div className="conf-inline-edit-box">
                                        <input 
                                            type="text"
                                            className="conf-inline-edit-input"
                                            value={editingParam.value}
                                            onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                            autoFocus
                                            onFocus={(e) => e.target.select()}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') handleSaveParam(param);
                                                if (e.key === 'Escape') setEditingParam(null);
                                            }}
                                            disabled={saving}
                                        />
                                        <button className="conf-btn-save-mini" onClick={() => handleSaveParam(param)} disabled={saving} title="Salvar alteração">
                                            <Save size={12} /> Salvar
                                        </button>
                                        <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving} title="Cancelar edição">
                                            <X size={12} />
                                        </button>
                                    </div>
                                ) : (
                                    <div className="conf-result-inner-grid">
                                        <div className="conf-result-val-col">
                                            <span 
                                                className="conf-result-val-text"
                                                style={{ color: abnormalStatus === 'above' || abnormalStatus === 'below' ? '#dc2626' : '#0f172a' }}
                                            >
                                                {displayValue}
                                            </span>
                                            {abnormalStatus === 'below' && (
                                                <span className="lab-conf-badge-abnormal">Abaixo</span>
                                            )}
                                            {abnormalStatus === 'above' && (
                                                <span className="lab-conf-badge-abnormal">Acima</span>
                                            )}
                                            {abnormalStatus === 'normal' && param.min_value !== null && (
                                                <span className="lab-conf-badge-normal">Normal</span>
                                            )}
                                        </div>
                                        <div className="conf-result-unit-col">
                                            {param.unit || ''}
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* VALOR DE REFERÊNCIA (1fr) */}
                            <div className="conf-simple-td col-ref">
                                <span className="conf-ref-text">
                                    {refDisplay}
                                </span>
                            </div>

                            {/* AÇÃO (100px fixo, centralizado) */}
                            <div className="conf-simple-td col-action">
                                {!isEditing && canWrite && !isCalc && (
                                    <button 
                                        className="conf-btn-edit" 
                                        onClick={() => setEditingParam({ id: param.id, value: rawParamValue, isText: param.result_type === 'TEXTO' })}
                                        disabled={saving || !!editingParam}
                                        title="Editar valor deste parâmetro"
                                    >
                                        <Edit2 size={13} />
                                        <span>Editar</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

/* ==========================================================================
   SUB-COMPONENTE: HEMO - HEMOGRAMA COMPLETO (Layout Reorganizado)
   Estrutura:
   1. Linha Superior: Eritrograma (~44%) | Leucograma (~56%)
   2. Faixa Intermediária: Plaquetas (Horizontal)
   3. Linha Inferior: Série Eritrocitária | Série Leucocitária | Série Plaquetária (3 colunas)
   ========================================================================== */
const HemoExamView = ({ examDetails, selectedExam, selectedProtocol, editingParam, setEditingParam, handleSaveParam, saving, isAbnormal, canWrite }) => {
    const ageDays = getPatientAgeDays(selectedProtocol);
    const sexGroup = getPatientSexGroup(selectedProtocol);

    const eritroCodes = new Set(['HEMACIAS', 'HEMOGLOBINA', 'HEMATOCRITO', 'HCM', 'VCM', 'CHCM', 'RDW']);
    const leucTotalCode = 'LEUCOCITOS';
    const leucDiffCodes = new Set([
        'BASTONETES', 'SEGMENTADOS', 'EOSINOFILOS', 'BASOFILOS', 
        'LINFOCITOS_TIPICOS', 'LINFOCITOS_ATIPICOS', 'MONOCITOS', 
        'MIELOCITOS', 'METAMIELOCITOS', 'PLASMOCITOS'
    ]);
    const plaqCodes = new Set(['PLAQUETAS']);
    const obsCodes = new Set([
        'OBS_ERITROGRAMA', 'OBSERVACOES_ERITROGRAMA', 'SERIE_ERITROCITARIA', 'S_ERITROCITARIA',
        'SERIE_LEUCOCITARIA', 'S_LEUCOCITARIA', 'OBS_LEUCOGRAMA', 'OBSERVACOES_LEUCOGRAMA',
        'SERIE_PLAQUETARIA', 'S_PLAQUETARIA', 'OBS_PLAQUETAS', 'OBSERVACOES_PLAQUETAS',
        'OBS_MORFOLOGICAS', 'OBSERVACOES_MORFOLOGICAS', 'OBS_MORFOLOGIA', 'MORFOLOGIA',
        'OBS_GERAL', 'OBSERVACAO_GERAL', 'OBS_GERAIS', 'OBSERVACOES_GERAIS', 'OBS_EXAME', 'OBSERVACOES', 'OBS'
    ]);

    const normalizeCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');

    const eritroParams = [];
    let leucTotalParam = null;
    const leucDiffParams = [];
    let plaquetasParam = null;
    const morphologyParams = [];
    const otherParams = [];

    examDetails.forEach(param => {
        const code = normalizeCode(param.parameter_code || param.code);
        if (eritroCodes.has(code)) {
            eritroParams.push(param);
        } else if (code === leucTotalCode) {
            leucTotalParam = param;
        } else if (leucDiffCodes.has(code)) {
            leucDiffParams.push(param);
        } else if (plaqCodes.has(code)) {
            plaquetasParam = param;
        } else if (obsCodes.has(code) || isHemoMorphologyParameter(code, param.parameter_name) || param.result_type === 'TEXTO') {
            morphologyParams.push(param);
        } else {
            otherParams.push(param);
        }
    });

    // Mapeamento canônico das 3 Séries de Morfologia + Observação Geral
    let morphEritro = null;
    let morphLeuco = null;
    let morphPlaq = null;
    let obsGeralParam = null;

    morphologyParams.forEach(param => {
        const code = normalizeCode(param.parameter_code || param.code);
        const name = String(param.parameter_name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
        
        const isEritro = code.includes('ERITRO') || name.includes('ERITRO');
        const isLeuco = (code.includes('LEUCO') || name.includes('LEUCO')) && !code.includes('TOTAL') && !code.includes('DIF');
        const isPlaq = code.includes('PLAQUET') || name.includes('PLAQUET');
        const isGeral = code.includes('GERAL') || code.includes('GERAIS') || name.includes('GERAL') || code === 'OBS' || code === 'OBSERVACOES' || code === 'OBS_EXAME';

        if (isEritro) {
            if (!morphEritro) {
                morphEritro = param;
            } else if ((param.value_text && param.value_text.trim()) && (!morphEritro.value_text || !morphEritro.value_text.trim())) {
                morphEritro = param;
            }
        } else if (isLeuco) {
            if (!morphLeuco) {
                morphLeuco = param;
            } else if ((param.value_text && param.value_text.trim()) && (!morphLeuco.value_text || !morphLeuco.value_text.trim())) {
                morphLeuco = param;
            }
        } else if (isPlaq) {
            if (!morphPlaq) {
                morphPlaq = param;
            } else if ((param.value_text && param.value_text.trim()) && (!morphPlaq.value_text || !morphPlaq.value_text.trim())) {
                morphPlaq = param;
            }
        } else if (isGeral) {
            if (!obsGeralParam) {
                obsGeralParam = param;
            } else if ((param.value_text && param.value_text.trim()) && (!obsGeralParam.value_text || !obsGeralParam.value_text.trim())) {
                obsGeralParam = param;
            }
        } else {
            // Outro parâmetro textual restante vira observação geral
            if (!obsGeralParam) {
                obsGeralParam = param;
            }
        }
    });

    const renderHemoRef = (param) => {
        const code = normalizeCode(param.parameter_code || param.code);
        const resolved = resolveHemoReference(code, param.reference_text, ageDays, sexGroup);
        if (resolved && resolved.valid && resolved.text) {
            return `Ref: ${formatHemoReferenceText(resolved.text, code)}`;
        }
        if (param.reference_text) {
            return `Ref: ${formatHemoReferenceText(param.reference_text, code, false)}`;
        }
        if (param.min_value !== null || param.max_value !== null) {
            return `Ref: ${param.min_value ?? 0} – ${param.max_value ?? '∞'}`;
        }
        return '';
    };

    const renderMorphologyCard = (title, param, defaultPlaceholder) => {
        const rawVal = param ? (param.value_text || '') : '';
        const expandedText = (rawVal && expandHemogramaMorphologyAbbreviations(rawVal)) || defaultPlaceholder;
        const isEditing = param && editingParam?.id === param.id;

        return (
            <div className="conf-morph-card">
                <div className="conf-morph-card-header">
                    <span className="conf-morph-card-title">{title}</span>
                    {param && !isEditing && canWrite && (
                        <button 
                            className="conf-compact-edit-btn" 
                            onClick={() => setEditingParam({ id: param.id, value: rawVal, isText: true })}
                            disabled={saving || !!editingParam}
                            title="Editar observação"
                        >
                            <Edit2 size={11} />
                        </button>
                    )}
                </div>

                {isEditing ? (
                    <div className="conf-morph-edit-area">
                        <textarea 
                            className="conf-morph-textarea"
                            value={editingParam.value}
                            onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                            autoFocus
                            rows={2}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                    e.preventDefault();
                                    handleSaveParam(param);
                                }
                                if (e.key === 'Escape') setEditingParam(null);
                            }}
                            disabled={saving}
                        />
                        <div className="conf-morph-actions">
                            <button className="conf-btn-save-mini" onClick={() => handleSaveParam(param)} disabled={saving}>
                                <Save size={10} /> Salvar
                            </button>
                            <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving}>
                                Cancelar
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="conf-morph-text-body">
                        {expandedText}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="conf-hemo-layout-wrapper">
            {/* 1. LINHA PRINCIPAL: ERITROGRAMA & LEUCOGRAMA */}
            <div className="conf-hemo-top-grid">
                {/* ERITROGRAMA (Esquerda) */}
                <div className="conf-hemo-box eritro-box">
                    <div className="conf-hemo-box-header">
                        <span className="conf-hemo-box-title">ERITROGRAMA</span>
                        <span className="conf-hemo-box-count">{eritroParams.length} parâmetros</span>
                    </div>

                    <div className="conf-hemo-col-headers eritro-grid">
                        <span>PARÂMETRO</span>
                        <span style={{ textAlign: 'center' }}>RESULTADO</span>
                        <span>REFERÊNCIA</span>
                        <span></span>
                    </div>

                    <div className="conf-hemo-box-rows">
                        {eritroParams.map(param => {
                            const code = normalizeCode(param.parameter_code || param.code);
                            const isCalc = isCalculatedParameter('HEMO', code);
                            const displayVal = formatLabValue(code, param.result_type, param.value_numeric, param.value_text, 'HEMO', param.parameter_name);
                            const rawParamValue = param.value_text !== null && param.value_text !== undefined 
                                ? param.value_text 
                                : (param.value_numeric !== null && param.value_numeric !== undefined ? String(param.value_numeric) : (displayVal || ''));
                            const abnormal = isAbnormal(param.value_numeric, param.min_value, param.max_value);
                            const isEditing = editingParam?.id === param.id && !isCalc;
                            const refText = renderHemoRef(param);

                            return (
                                <div key={param.id} className="conf-hemo-row eritro-grid">
                                    <div className="conf-hemo-col-param-name" title={param.parameter_name || param.parameter_code}>
                                        {param.parameter_name || param.parameter_code}
                                    </div>

                                    {isEditing ? (
                                        <div className="conf-inline-edit-box conf-hemo-edit-span">
                                            <input 
                                                type="text"
                                                className="conf-inline-edit-input"
                                                style={{ width: '85px', height: '22px', fontSize: '0.78rem' }}
                                                value={editingParam.value}
                                                onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                                autoFocus
                                                onFocus={(e) => e.target.select()}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') handleSaveParam(param);
                                                    if (e.key === 'Escape') setEditingParam(null);
                                                }}
                                                disabled={saving}
                                            />
                                            <button className="conf-btn-save-mini" onClick={() => handleSaveParam(param)} disabled={saving} title="Salvar">
                                                <Save size={10} />
                                            </button>
                                            <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving} title="Cancelar">
                                                <X size={10} />
                                            </button>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="conf-hemo-col-val">
                                                <span className="conf-hemo-val-number" style={{ color: abnormal === 'above' || abnormal === 'below' ? '#dc2626' : '#0f172a' }}>
                                                    {displayVal}
                                                </span>
                                                {param.unit && <span className="conf-hemo-unit-text">{param.unit}</span>}
                                            </div>

                                            <div className="conf-hemo-col-ref" title={refText}>
                                                {refText}
                                            </div>

                                            <div className="conf-hemo-col-action">
                                                {canWrite && !isCalc && (
                                                    <button 
                                                        className="conf-compact-edit-btn" 
                                                        onClick={() => setEditingParam({ id: param.id, value: rawParamValue, isText: false })}
                                                        disabled={saving || !!editingParam}
                                                        title="Editar parâmetro"
                                                    >
                                                        <Edit2 size={11} />
                                                    </button>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* LEUCOGRAMA (Direita) */}
                <div className="conf-hemo-box leuco-box">
                    <div className="conf-hemo-box-header">
                        <span className="conf-hemo-box-title">LEUCOGRAMA</span>
                        <span className="conf-hemo-box-count">{leucDiffParams.length + (leucTotalParam ? 1 : 0)} parâmetros</span>
                    </div>

                    <div className="conf-hemo-col-headers leuco-grid">
                        <span>PARÂMETRO</span>
                        <span style={{ textAlign: 'center' }}>RESULTADO</span>
                        <span>REFERÊNCIA</span>
                        <span></span>
                    </div>

                    <div className="conf-hemo-box-rows">
                        {/* Linha Destacada: Leucócitos Totais */}
                        {leucTotalParam && (
                            <div className="conf-hemo-row leuco-grid conf-leuc-total-row">
                                <div className="conf-hemo-col-param-name conf-leuc-total-name">
                                    LEUCÓCITOS TOTAIS
                                </div>

                                {editingParam?.id === leucTotalParam.id ? (
                                    <div className="conf-inline-edit-box conf-hemo-edit-span">
                                        <input 
                                            type="text"
                                            className="conf-inline-edit-input"
                                            style={{ width: '90px', height: '22px', fontSize: '0.78rem' }}
                                            value={editingParam.value}
                                            onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                            autoFocus
                                            onFocus={(e) => e.target.select()}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') handleSaveParam(leucTotalParam);
                                                if (e.key === 'Escape') setEditingParam(null);
                                            }}
                                            disabled={saving}
                                        />
                                        <button className="conf-btn-save-mini" onClick={() => handleSaveParam(leucTotalParam)} disabled={saving} title="Salvar">
                                            <Save size={10} />
                                        </button>
                                        <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving} title="Cancelar">
                                            <X size={10} />
                                        </button>
                                    </div>
                                ) : (
                                    <>
                                        <div className="conf-hemo-col-val">
                                            <span className="conf-hemo-val-number conf-leuc-total-number">
                                                {formatLabValue('LEUCOCITOS', 'NUMERICO', leucTotalParam.value_numeric, leucTotalParam.value_text, 'HEMO')}
                                            </span>
                                            <span className="conf-hemo-unit-text">/mm³</span>
                                        </div>

                                        <div className="conf-hemo-col-ref" title={renderHemoRef(leucTotalParam) || 'Ref: 4.000 a 10.000 /mm³'}>
                                            {renderHemoRef(leucTotalParam) || 'Ref: 4.000 a 10.000 /mm³'}
                                        </div>

                                        <div className="conf-hemo-col-action">
                                            {canWrite && (
                                                <button 
                                                    className="conf-compact-edit-btn" 
                                                    onClick={() => setEditingParam({ 
                                                        id: leucTotalParam.id, 
                                                        value: leucTotalParam.value_numeric !== null ? String(leucTotalParam.value_numeric) : (leucTotalParam.value_text || ''),
                                                        isText: false
                                                    })}
                                                    disabled={saving || !!editingParam}
                                                    title="Editar Leucócitos Totais"
                                                >
                                                    <Edit2 size={11} />
                                                </button>
                                            )}
                                        </div>
                                    </>
                                )}
                            </div>
                        )}

                        {/* Parâmetros do Diferencial */}
                        {leucDiffParams.map(param => {
                            const code = normalizeCode(param.parameter_code || param.code);
                            const displayVal = formatLabValue(code, param.result_type, param.value_numeric, param.value_text, 'HEMO', param.parameter_name);
                            const rawParamValue = param.value_text !== null && param.value_text !== undefined 
                                ? param.value_text 
                                : (param.value_numeric !== null && param.value_numeric !== undefined ? String(param.value_numeric) : (displayVal || ''));
                            const isEditing = editingParam?.id === param.id;
                            const refText = renderHemoRef(param);

                            return (
                                <div key={param.id} className="conf-hemo-row leuco-grid">
                                    <div className="conf-hemo-col-param-name" title={param.parameter_name || param.parameter_code}>
                                        {param.parameter_name || param.parameter_code}
                                    </div>

                                    {isEditing ? (
                                        <div className="conf-inline-edit-box conf-hemo-edit-span">
                                            <input 
                                                type="text"
                                                className="conf-inline-edit-input"
                                                style={{ width: '75px', height: '22px', fontSize: '0.78rem' }}
                                                value={editingParam.value}
                                                onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                                autoFocus
                                                onFocus={(e) => e.target.select()}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') handleSaveParam(param);
                                                    if (e.key === 'Escape') setEditingParam(null);
                                                }}
                                                disabled={saving}
                                            />
                                            <button className="conf-btn-save-mini" onClick={() => handleSaveParam(param)} disabled={saving} title="Salvar">
                                                <Save size={10} />
                                            </button>
                                            <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving} title="Cancelar">
                                                <X size={10} />
                                            </button>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="conf-hemo-col-val">
                                                <span className="conf-hemo-val-number">
                                                    {displayVal}
                                                </span>
                                                <span className="conf-hemo-unit-text">%</span>
                                            </div>

                                            <div className="conf-hemo-col-ref" title={refText}>
                                                {refText}
                                            </div>

                                            <div className="conf-hemo-col-action">
                                                {canWrite && (
                                                    <button 
                                                        className="conf-compact-edit-btn" 
                                                        onClick={() => setEditingParam({ id: param.id, value: rawParamValue, isText: false })}
                                                        disabled={saving || !!editingParam}
                                                        title="Editar"
                                                    >
                                                        <Edit2 size={11} />
                                                    </button>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>

            {/* 2. FAIXA INTERMEDIÁRIA: PLAQUETAS */}
            {plaquetasParam && (
                <div className="conf-hemo-plaq-banner">
                    <div className="conf-hemo-plaq-label">PLAQUETAS</div>

                    {editingParam?.id === plaquetasParam.id ? (
                        <div className="conf-inline-edit-box conf-hemo-edit-span">
                            <input 
                                type="text"
                                className="conf-inline-edit-input"
                                style={{ width: '100px', height: '22px', fontSize: '0.80rem' }}
                                value={editingParam.value}
                                onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                autoFocus
                                onFocus={(e) => e.target.select()}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSaveParam(plaquetasParam);
                                    if (e.key === 'Escape') setEditingParam(null);
                                }}
                                disabled={saving}
                            />
                            <button className="conf-btn-save-mini" onClick={() => handleSaveParam(plaquetasParam)} disabled={saving} title="Salvar">
                                <Save size={10} />
                            </button>
                            <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving} title="Cancelar">
                                <X size={10} />
                            </button>
                        </div>
                    ) : (
                        <>
                            <div className="conf-hemo-col-val">
                                <span className="conf-hemo-val-number conf-hemo-plaq-value">
                                    {formatLabValue('PLAQUETAS', 'NUMERICO', plaquetasParam.value_numeric, plaquetasParam.value_text, 'HEMO')}
                                </span>
                                <span className="conf-hemo-unit-text">/mm³</span>
                            </div>

                            <div className="conf-hemo-col-ref conf-hemo-plaq-ref" title={renderHemoRef(plaquetasParam) || 'Ref: 150.000 – 450.000 /mm³'}>
                                {renderHemoRef(plaquetasParam) || 'Ref: 150.000 – 450.000 /mm³'}
                            </div>

                            <div className="conf-hemo-col-action">
                                <button 
                                    className="conf-compact-edit-btn" 
                                    onClick={() => setEditingParam({ 
                                        id: plaquetasParam.id, 
                                        value: plaquetasParam.value_numeric !== null ? String(plaquetasParam.value_numeric) : (plaquetasParam.value_text || ''),
                                        isText: false
                                    })}
                                    disabled={saving || !!editingParam}
                                    title="Editar Plaquetas"
                                >
                                    <Edit2 size={11} />
                                </button>
                            </div>
                        </>
                    )}
                </div>
            )}

            {/* 3. LINHA INFERIOR: MORFOLOGIA EM 3 BLOCOS HORIZONTAIS */}
            <div className="conf-hemo-morph-grid">
                {renderMorphologyCard(
                    'SÉRIE ERITROCITÁRIA', 
                    morphEritro, 
                    'Hemácias normocíticas e normocrômicas.'
                )}
                {renderMorphologyCard(
                    'SÉRIE LEUCOCITÁRIA', 
                    morphLeuco, 
                    'Leucócitos com morfologia preservada.'
                )}
                {renderMorphologyCard(
                    'SÉRIE PLAQUETÁRIA', 
                    morphPlaq, 
                    'Plaquetas morfologicamente normais.'
                )}
            </div>

            {/* 4. OBSERVAÇÃO GERAL DO HEMO */}
            {obsGeralParam && (
                <div className="conf-hemo-obs-bar">
                    <div className="conf-hemo-obs-content">
                        <Info size={14} className="text-primary" />
                        <strong>Observação Geral:</strong>
                        {editingParam?.id === obsGeralParam.id ? (
                            <div className="conf-inline-edit-box" style={{ flex: 1, marginLeft: '6px' }}>
                                <input 
                                    type="text"
                                    className="conf-inline-edit-input"
                                    style={{ flex: 1, height: '24px' }}
                                    value={editingParam.value}
                                    onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                    autoFocus
                                    onFocus={(e) => e.target.select()}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSaveParam(obsGeralParam);
                                        if (e.key === 'Escape') setEditingParam(null);
                                    }}
                                    disabled={saving}
                                />
                                <button className="conf-btn-save-mini" onClick={() => handleSaveParam(obsGeralParam)} disabled={saving}>
                                    <Save size={11} /> Salvar
                                </button>
                                <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving}>
                                    <X size={11} />
                                </button>
                            </div>
                        ) : (
                            <span>{obsGeralParam.value_text || 'Sem observações gerais'}</span>
                        )}
                    </div>

                    {editingParam?.id !== obsGeralParam.id && canWrite && (
                        <button 
                            className="conf-compact-edit-btn" 
                            onClick={() => setEditingParam({ id: obsGeralParam.id, value: obsGeralParam.value_text || '', isText: true })}
                            disabled={saving || !!editingParam}
                            title="Editar Observação Geral"
                        >
                            <Edit2 size={11} />
                        </button>
                    )}
                </div>
            )}

            {otherParams.length > 0 && (
                <div className="conf-hemo-other-params">
                    {otherParams.map(param => {
                        const displayVal = formatLabValue(param.parameter_code, param.result_type, param.value_numeric, param.value_text, 'HEMO', param.parameter_name);
                        return (
                            <div key={param.id} className="conf-hemo-row eritro-grid">
                                <div className="conf-hemo-col-param-name">{param.parameter_name || param.parameter_code}</div>
                                <div className="conf-hemo-col-val">
                                    <span className="conf-hemo-val-number">{displayVal}</span>
                                </div>
                                <div className="conf-hemo-col-ref"></div>
                                <div className="conf-hemo-col-action"></div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

/* ==========================================================================
   SUB-COMPONENTE: URI - URINA TIPO I (Linha 1: Físico + Químico | Linha 2: Sedimentoscopia 100%)
   ========================================================================== */
const UriExamView = ({ examDetails, selectedExam, selectedProtocol, editingParam, setEditingParam, handleSaveParam, saving, isAbnormal, canWrite }) => {
    const fisicoKeys = new Set([
        URI_PARAM_CANONICAL_KEYS.VOLUME,
        URI_PARAM_CANONICAL_KEYS.COR,
        URI_PARAM_CANONICAL_KEYS.ASPECTO,
        URI_PARAM_CANONICAL_KEYS.DENSIDADE,
        URI_PARAM_CANONICAL_KEYS.PH
    ]);

    const quimicoKeys = new Set([
        URI_PARAM_CANONICAL_KEYS.PROTEINAS,
        URI_PARAM_CANONICAL_KEYS.CORPOS_CETONICOS,
        URI_PARAM_CANONICAL_KEYS.GLICOSE,
        URI_PARAM_CANONICAL_KEYS.UROBILINOGENIO,
        URI_PARAM_CANONICAL_KEYS.BILIRRUBINA,
        URI_PARAM_CANONICAL_KEYS.SANGUE_HEMOGLOBINA,
        URI_PARAM_CANONICAL_KEYS.NITRITO
    ]);

    const sedimentoKeys = new Set([
        URI_PARAM_CANONICAL_KEYS.CELULAS_EPITELIAIS,
        URI_PARAM_CANONICAL_KEYS.FILAMENTOS_MUCO,
        URI_PARAM_CANONICAL_KEYS.LEUCOCITOS,
        URI_PARAM_CANONICAL_KEYS.HEMACIAS,
        URI_PARAM_CANONICAL_KEYS.BACTERIAS,
        URI_PARAM_CANONICAL_KEYS.CILINDROS,
        URI_PARAM_CANONICAL_KEYS.CRISTAIS,
        URI_PARAM_CANONICAL_KEYS.ESTRUTURAS_LEVEDURIFORMES
    ]);

    const fisicoParams = [];
    const quimicoParams = [];
    const sedimentoParams = [];
    let obsParam = null;

    examDetails.forEach(param => {
        const canonicalKey = getUriParameterKey(param);
        if (canonicalKey === URI_PARAM_CANONICAL_KEYS.OBSERVACAO) {
            obsParam = param;
        } else if (fisicoKeys.has(canonicalKey)) {
            fisicoParams.push(param);
        } else if (quimicoKeys.has(canonicalKey)) {
            quimicoParams.push(param);
        } else if (sedimentoKeys.has(canonicalKey)) {
            sedimentoParams.push(param);
        } else {
            const name = (param.parameter_name || param.parameter_code || '').toUpperCase();
            if (name.includes('VOL') || name.includes('COR') || name.includes('ASP') || name.includes('DENS') || name.includes('PH')) {
                fisicoParams.push(param);
            } else if (name.includes('PROT') || name.includes('GLIC') || name.includes('NIT') || name.includes('BIL') || name.includes('URO')) {
                quimicoParams.push(param);
            } else {
                sedimentoParams.push(param);
            }
        }
    });

    const renderUriValueAndUnit = (valStr, unitStr) => {
        const val = (valStr !== null && valStr !== undefined) ? String(valStr).trim() : '';
        const unit = (unitStr !== null && unitStr !== undefined) ? String(unitStr).trim() : '';

        // Identifica se "por campo" está no valor ou na unidade
        const valHasPorCampo = /por\s*campo|\/campo|p\/\s*campo/i.test(val);
        const unitHasPorCampo = /por\s*campo|\/campo|p\/\s*campo/i.test(unit);

        if (valHasPorCampo) {
            const mainVal = val.replace(/\s*(?:\(?por\s*campo\)?|\(?\/campo\)?|\(?p\/\s*campo\)?)\s*$/i, '').trim();
            return (
                <>
                    <span className="conf-uri-val-number">{mainVal || val}</span>
                    <span className="conf-uri-field-subtext"> (por campo)</span>
                </>
            );
        }

        if (unitHasPorCampo) {
            return (
                <>
                    <span className="conf-uri-val-number">{val || 'Não informado'}</span>
                    <span className="conf-uri-field-subtext"> (por campo)</span>
                </>
            );
        }

        return (
            <>
                <span className="conf-uri-val-number">{val || 'Não informado'}</span>
                {unit && <span className="conf-uri-unit-text">{unit}</span>}
            </>
        );
    };

    const renderUriRow = (param, gridClass = 'uri-fisico-grid') => {
        const displayName = getUriParameterDisplayName(param) || param.parameter_name || param.parameter_code;
        const rawVal = param.value_text !== null && param.value_text !== undefined 
            ? param.value_text 
            : (param.value_numeric !== null && param.value_numeric !== undefined ? String(param.value_numeric) : '');
        
        const expandedVal = expandUriFieldValue(param, rawVal) || 'Não informado';
        const isEditing = editingParam?.id === param.id;
        const refText = param.reference_text || (param.min_value !== null ? `${param.min_value} – ${param.max_value || ''}` : '');

        return (
            <div key={param.id} className={`conf-uri-row ${gridClass}`}>
                <div className="conf-uri-col-name" title={displayName}>
                    {displayName}
                </div>

                {isEditing ? (
                    <div className="conf-inline-edit-box conf-uri-edit-span">
                        <input 
                            type="text"
                            className="conf-inline-edit-input"
                            style={{ width: '110px', height: '22px', fontSize: '0.78rem' }}
                            value={editingParam.value}
                            onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                            autoFocus
                            onFocus={(e) => e.target.select()}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSaveParam(param);
                                if (e.key === 'Escape') setEditingParam(null);
                            }}
                            disabled={saving}
                        />
                        <button className="conf-btn-save-mini" onClick={() => handleSaveParam(param)} disabled={saving} title="Salvar">
                            <Save size={10} />
                        </button>
                        <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving} title="Cancelar">
                            <X size={10} />
                        </button>
                    </div>
                ) : (
                    <>
                        <div className="conf-uri-col-val">
                            {renderUriValueAndUnit(expandedVal, param.unit)}
                        </div>

                        <div className="conf-uri-col-ref" title={refText ? `Ref: ${refText}` : ''}>
                            {refText ? `Ref: ${refText}` : ''}
                        </div>

                        <div className="conf-uri-col-action">
                            {canWrite && (
                                <button 
                                    className="conf-compact-edit-btn" 
                                    onClick={() => setEditingParam({ id: param.id, value: rawVal, isText: true })}
                                    disabled={saving || !!editingParam}
                                    title="Editar"
                                >
                                    <Edit2 size={11} />
                                </button>
                            )}
                        </div>
                    </>
                )}
            </div>
        );
    };

    const obsText = obsParam ? (obsParam.value_text || obsParam.observation || '') : '';
    const expandedObs = expandRcText(obsText);

    return (
        <div className="conf-uri-wrapper">
            {/* LINHA 1: EXAME FÍSICO & EXAME QUÍMICO */}
            <div className="conf-uri-top-grid">
                {/* EXAME FÍSICO */}
                <div className="conf-uri-box col-fisico">
                    <div className="conf-uri-box-header">
                        <span className="conf-uri-box-title">EXAME FÍSICO</span>
                        <span className="conf-uri-box-count">{fisicoParams.length} parâmetros</span>
                    </div>
                    <div className="conf-uri-col-headers uri-fisico-grid">
                        <span>PARÂMETRO</span>
                        <span style={{ textAlign: 'right' }}>RESULTADO</span>
                        <span>REFERÊNCIA</span>
                        <span></span>
                    </div>
                    <div className="conf-uri-box-rows">
                        {fisicoParams.map(p => renderUriRow(p, 'uri-fisico-grid'))}
                    </div>
                </div>

                {/* EXAME QUÍMICO */}
                <div className="conf-uri-box col-quimico">
                    <div className="conf-uri-box-header">
                        <span className="conf-uri-box-title">EXAME QUÍMICO</span>
                        <span className="conf-uri-box-count">{quimicoParams.length} parâmetros</span>
                    </div>
                    <div className="conf-uri-col-headers uri-quimico-grid">
                        <span>PARÂMETRO</span>
                        <span style={{ textAlign: 'right' }}>RESULTADO</span>
                        <span>REFERÊNCIA</span>
                        <span></span>
                    </div>
                    <div className="conf-uri-box-rows">
                        {quimicoParams.map(p => renderUriRow(p, 'uri-quimico-grid'))}
                    </div>
                </div>
            </div>

            {/* LINHA 2: SEDIMENTOSCOPIA (LARGURA TOTAL 100%) */}
            <div className="conf-uri-bottom-full">
                <div className="conf-uri-box col-sedimento-full">
                    <div className="conf-uri-box-header">
                        <span className="conf-uri-box-title">SEDIMENTOSCOPIA</span>
                        <span className="conf-uri-box-count">{sedimentoParams.length} parâmetros</span>
                    </div>
                    <div className="conf-uri-sedimento-header-row">
                        <div className="conf-uri-col-headers uri-sedimento-grid">
                            <span>PARÂMETRO</span>
                            <span style={{ textAlign: 'right' }}>RESULTADO</span>
                            <span>REFERÊNCIA</span>
                            <span></span>
                        </div>
                        <div className="conf-uri-col-headers uri-sedimento-grid">
                            <span>PARÂMETRO</span>
                            <span style={{ textAlign: 'right' }}>RESULTADO</span>
                            <span>REFERÊNCIA</span>
                            <span></span>
                        </div>
                    </div>
                    <div className="conf-uri-box-rows conf-uri-sedimento-grid-container">
                        {sedimentoParams.map(p => renderUriRow(p, 'uri-sedimento-grid'))}
                    </div>
                </div>
            </div>

            {/* LINHA 3: OBSERVAÇÃO GERAL DO URI */}
            {obsParam && (
                <div className="conf-uri-obs-bar">
                    <div className="conf-uri-obs-content">
                        <Info size={14} className="text-primary" />
                        <strong>Observação Geral:</strong>
                        {editingParam?.id === obsParam.id ? (
                            <div className="conf-inline-edit-box" style={{ flex: 1, marginLeft: '6px' }}>
                                <input 
                                    type="text"
                                    className="conf-inline-edit-input"
                                    style={{ flex: 1, height: '24px' }}
                                    value={editingParam.value}
                                    onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                    autoFocus
                                    onFocus={(e) => e.target.select()}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSaveParam(obsParam);
                                        if (e.key === 'Escape') setEditingParam(null);
                                    }}
                                    disabled={saving}
                                />
                                <button className="conf-btn-save-mini" onClick={() => handleSaveParam(obsParam)} disabled={saving}>
                                    <Save size={11} /> Salvar
                                </button>
                                <button className="conf-btn-cancel-mini" onClick={() => setEditingParam(null)} disabled={saving}>
                                    <X size={11} />
                                </button>
                            </div>
                        ) : (
                            <span>{expandedObs || 'Sem observações'}</span>
                        )}
                    </div>

                    {editingParam?.id !== obsParam.id && canWrite && (
                        <button 
                            className="conf-compact-edit-btn" 
                            onClick={() => setEditingParam({ id: obsParam.id, value: obsText, isText: true })}
                            disabled={saving || !!editingParam}
                            title="Editar Observação Geral"
                        >
                            <Edit2 size={11} />
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

/* ==========================================================================
   SUB-COMPONENTE: CITOLOGIA ONCÓTICA CÉRVICO-VAGINAL (CIT)
   ========================================================================== */
const CitologiaExamView = ({ examDetails, selectedExam, editingParam, setEditingParam, handleSaveParam, saving, canWrite }) => {
    const orderedParams = sortCitologiaParameters(examDetails || []);
    const shortParams = orderedParams.filter(p => isCitologiaShortParam(getCitologiaParamCode(p)));
    const descriptiveParams = orderedParams.filter(p => isCitologiaMultilineParam(getCitologiaParamCode(p)) || !isCitologiaShortParam(getCitologiaParamCode(p)));

    const getRawTextValue = (param) => {
        if (param?.value_text !== null && param?.value_text !== undefined) {
            return String(param.value_text);
        }
        if (param?.value_numeric !== null && param?.value_numeric !== undefined) {
            return String(param.value_numeric);
        }
        return '';
    };

    const generalObservation = typeof selectedExam?.general_observation === 'string'
        ? selectedExam.general_observation.trim()
        : '';

    return (
        <div className="conf-citologia-container">
            {shortParams.length > 0 && (
                <section className="conf-citologia-section">
                    <div className="conf-citologia-section-header">IDENTIFICAÇÃO E AMOSTRA</div>
                    <div className="conf-citologia-short-grid">
                        {shortParams.map((param) => {
                            const rawValue = getRawTextValue(param);
                            const isEditing = editingParam?.id === param.id;

                            return (
                                <div key={param.id} className="conf-citologia-short-item">
                                    <div className="conf-citologia-field-header">
                                        <span className="conf-citologia-field-title">
                                            {param.parameter_name || param.name || param.parameter_code}
                                        </span>
                                        {!isEditing && canWrite && (
                                            <button
                                                type="button"
                                                className="conf-citologia-edit-btn"
                                                onClick={() => setEditingParam({ id: param.id, value: rawValue, isText: true })}
                                                disabled={saving || !!editingParam}
                                                title="Editar campo"
                                            >
                                                <Edit2 size={12} />
                                                <span>Editar</span>
                                            </button>
                                        )}
                                    </div>

                                    {isEditing ? (
                                        <div className="conf-citologia-edit-block">
                                            <input
                                                type="text"
                                                className="conf-citologia-input"
                                                value={editingParam.value}
                                                onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                                autoFocus
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Escape') {
                                                        e.preventDefault();
                                                        setEditingParam(null);
                                                    }
                                                }}
                                                disabled={saving}
                                            />
                                            <div className="conf-citologia-edit-actions">
                                                <button
                                                    type="button"
                                                    className="conf-btn-save-mini"
                                                    onClick={() => handleSaveParam(param)}
                                                    disabled={saving}
                                                    title="Salvar alteração"
                                                >
                                                    <Save size={12} /> Salvar
                                                </button>
                                                <button
                                                    type="button"
                                                    className="conf-btn-cancel-mini"
                                                    onClick={() => setEditingParam(null)}
                                                    disabled={saving}
                                                    title="Cancelar edição"
                                                >
                                                    <X size={12} /> Cancelar
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className={`conf-citologia-short-value ${!rawValue.trim() ? 'is-empty' : ''}`}>
                                            {rawValue.trim() ? rawValue : 'Não informado'}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {descriptiveParams.length > 0 && (
                <section className="conf-citologia-section">
                    <div className="conf-citologia-section-header">DESCRIÇÃO CITOPATOLÓGICA</div>
                    <div className="conf-citologia-descriptive-list">
                        {descriptiveParams.map((param) => {
                            const rawValue = getRawTextValue(param);
                            const isEditing = editingParam?.id === param.id;

                            return (
                                <div key={param.id} className="conf-citologia-descriptive-card">
                                    <div className="conf-citologia-field-header">
                                        <span className="conf-citologia-field-title">
                                            {param.parameter_name || param.name || param.parameter_code}
                                        </span>
                                        {!isEditing && canWrite && (
                                            <button
                                                type="button"
                                                className="conf-citologia-edit-btn"
                                                onClick={() => setEditingParam({ id: param.id, value: rawValue, isText: true })}
                                                disabled={saving || !!editingParam}
                                                title="Editar descrição"
                                            >
                                                <Edit2 size={12} />
                                                <span>Editar</span>
                                            </button>
                                        )}
                                    </div>

                                    {isEditing ? (
                                        <div className="conf-citologia-edit-block">
                                            <textarea
                                                className="conf-citologia-textarea"
                                                value={editingParam.value}
                                                onChange={(e) => setEditingParam({ ...editingParam, value: e.target.value })}
                                                autoFocus
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Escape') {
                                                        e.preventDefault();
                                                        setEditingParam(null);
                                                    }
                                                }}
                                                disabled={saving}
                                            />
                                            <div className="conf-citologia-edit-actions">
                                                <button
                                                    type="button"
                                                    className="conf-btn-save-mini"
                                                    onClick={() => handleSaveParam(param)}
                                                    disabled={saving}
                                                    title="Salvar alteração"
                                                >
                                                    <Save size={12} /> Salvar
                                                </button>
                                                <button
                                                    type="button"
                                                    className="conf-btn-cancel-mini"
                                                    onClick={() => setEditingParam(null)}
                                                    disabled={saving}
                                                    title="Cancelar edição"
                                                >
                                                    <X size={12} /> Cancelar
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className={`conf-citologia-descriptive-value ${!rawValue.trim() ? 'is-empty' : ''}`}>
                                            {rawValue.trim() ? rawValue : 'Não informado'}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {generalObservation && (
                <section className="conf-citologia-section">
                    <div className="conf-citologia-section-header">OBSERVAÇÃO GERAL DO EXAME</div>
                    <div className="conf-citologia-general-obs">
                        {generalObservation}
                    </div>
                </section>
            )}
        </div>
    );
};

export default LaboratorioConferencia;

