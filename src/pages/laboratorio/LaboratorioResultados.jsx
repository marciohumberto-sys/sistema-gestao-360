import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, Navigate } from 'react-router-dom';
import { formatCpf } from '../../utils/formatters';
import { 
    TriangleAlert, Search, CheckCircle2, Clock, ChevronLeft, ChevronRight, Save, Activity, User, FileText,
    History, AlertCircle, Info, Loader2, RotateCcw, Layers, Pencil, ChevronDown, X
} from 'lucide-react';
import './LaboratorioResultados.css';
import { laboratorioResultadosService } from '../../services/api/laboratorioResultados.service';
import LaboratorioGerenciarExamesModal from '../../components/laboratorio/LaboratorioGerenciarExamesModal';
import ModalSolicitarRecoleta, {
    isLabRecoletaEnabled,
    canExamRequestRecoleta,
    RECOLETA_ORIGIN_STAGES
} from '../../components/laboratorio/ModalSolicitarRecoleta';
import { useAuth } from '../../context/AuthContext';
import { canWriteLaboratorio, canAccessLaboratorio } from '../../utils/laboratorioAcl';
import { 
    ATTENDANCE_ORIGINS, POSTOS_UNIDADES_ORDENADOS, TODAS_ORIGENS, normalizeString, formatAttendanceOrigin, 
    normalizeLabNumericInput, isLabValueEmpty, HEMO_INTEGER_COUNT_CODES, normalizeIntegerCountInput, 
    formatLabValue, resolveHemoReference, parseHemoNumber, formatHemoResultValue, expandRcText, 
    isHemoMorphologyParameter, isEritrogramaParameter, formatEritrogramaDecimal,
    isCalculatedParameter, parseBilNumber, applyHemoCalculations, applyBilCalculations, applyExamCalculations,
    formatProtocolDisplay, parseOperationalReference
} from '../../utils/laboratorioHelpers';
import {
    isUriExam,
    getUriParameterDisplayName,
    getUriSectionHeader,
    hasPersistedUriResults,
    applyUriInitialValues,
    expandUriFieldValue,
    normalizeUriFormValuesBeforeSave
} from '../../utils/uriHelpers';
import {
    LAB_EXAM_CATEGORIES,
    isCitologiaExam,
    isCitologiaShortParam,
    isCitologiaMultilineParam,
    getCitologiaParamCode,
    sortCitologiaParameters
} from '../../utils/citologiaHelpers';


// Equipamento preferencial padrão para novos resultados ainda não digitados
const PREFERRED_ANALYZER = 'Wiener Lab CM 250';
const LAST_ANALYZER_STORAGE_KEY_PREFIX = 'gpi:laboratorio:last-analyzer';

const getLastAnalyzerStorageKey = (tenantId, userId) => {
    if (!tenantId || !userId) return null;
    return `${LAST_ANALYZER_STORAGE_KEY_PREFIX}:${String(tenantId).trim()}:${String(userId).trim()}`;
};

const getCachedAnalyzer = (tenantId, userId) => {
    if (typeof window === 'undefined') return '';
    const storageKey = getLastAnalyzerStorageKey(tenantId, userId);
    if (!storageKey) return '';

    try {
        return String(window.localStorage.getItem(storageKey) || '').trim();
    } catch (error) {
        console.warn('Não foi possível recuperar o último equipamento utilizado:', error);
        return '';
    }
};

const saveCachedAnalyzer = (tenantId, userId, analyzerName) => {
    if (typeof window === 'undefined') return;
    const storageKey = getLastAnalyzerStorageKey(tenantId, userId);
    const normalizedAnalyzer = String(analyzerName || '').trim();
    if (!storageKey || !normalizedAnalyzer) return;

    try {
        window.localStorage.setItem(storageKey, normalizedAnalyzer);
    } catch (error) {
        console.warn('Não foi possível guardar o último equipamento utilizado:', error);
    }
};

const isNewUntypedLabResult = (result) => {
    const savedAnalyzer = result?.savedAnalyzer ?? result?.analyzer_name ?? null;
    const hasSavedAnalyzer = savedAnalyzer !== null && String(savedAnalyzer).trim() !== '';
    const hasTypedAt = result?.typed_at !== null && result?.typed_at !== undefined && String(result.typed_at).trim() !== '';
    return !hasSavedAnalyzer && !hasTypedAt;
};

const resolveInitialAnalyzer = (result, { tenantId = null, userId = null } = {}) => {
    const savedAnalyzer = result?.savedAnalyzer ?? result?.analyzer_name ?? null;
    if (savedAnalyzer !== null && String(savedAnalyzer).trim() !== '') {
        return savedAnalyzer;
    }

    if (isNewUntypedLabResult(result)) {
        const available = Array.isArray(result?.availableAnalyzers) ? result.availableAnalyzers : [];
        const cachedAnalyzer = getCachedAnalyzer(tenantId, userId);
        if (cachedAnalyzer) {
            const cachedMatch = available.find(
                (analyzer) => String(analyzer || '').trim().toLowerCase() === cachedAnalyzer.toLowerCase()
            );
            if (cachedMatch) {
                return cachedMatch;
            }
        }

        const preferredMatch = available.find(
            (analyzer) => String(analyzer || '').trim().toLowerCase() === PREFERRED_ANALYZER.toLowerCase()
        );
        if (preferredMatch) {
            return preferredMatch;
        }
    }

    return result?.defaultAnalyzer || null;
};

const resolveAnalyzerReferenceText = (param, analyzerName, analyzerReferences = [], examId = null) => {
    if (!param) return '';
    const pId = param.parameter_id || param.id;
    const targetExamId = examId ?? param.exam_id ?? null;
    const normalizedAnalyzer = String(analyzerName || '').trim().toLowerCase();
    const refs = Array.isArray(analyzerReferences) ? analyzerReferences : [];

    const override = refs.find((r) => {
        const matchesParam = String(r.parameter_id) === String(pId);
        const matchesAnalyzer = String(r.analyzer_name || '').trim().toLowerCase() === normalizedAnalyzer;
        const matchesExam =
            !targetExamId || !r.exam_id || String(r.exam_id) === String(targetExamId);
        return matchesParam && matchesAnalyzer && matchesExam;
    });

    if (override && override.reference_text !== null && override.reference_text !== undefined) {
        return override.reference_text;
    }

    return param.catalog_reference_text !== undefined && param.catalog_reference_text !== null
        ? param.catalog_reference_text
        : param.reference_text;
};

// Códigos dos parâmetros percentuais do Leucograma (HEMO)
const HEMO_LEUCOGRAMA_PERCENTUAL_CODES = new Set([
    'MIELOCITOS', 'METAMIELOCITOS', 'BASTONETES', 'SEGMENTADOS',
    'EOSINOFILOS', 'BASOFILOS', 'LINFOCITOS_TIPICOS', 'LINFOCITOS_ATIPICOS',
    'MONOCITOS', 'PLASMOCITOS'
]);

// Função auxiliar para calcular a soma percentual do Leucograma (HEMO)
const calculateLeucogramaTotal = (formValuesState) => {
    return Object.values(formValuesState || {}).reduce((sum, v) => {
        const code = String(v.parameter_code || v.code || '').toUpperCase();
        if (!HEMO_LEUCOGRAMA_PERCENTUAL_CODES.has(code)) return sum;
        const raw = v.value_numeric;
        if (raw === null || raw === undefined || raw === '') return sum;
        const num = parseInt(String(raw).replace(',', '.'), 10);
        return isNaN(num) ? sum : sum + num;
    }, 0);
};


const getLocalDateInputValue = (date = new Date()) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const extractCollectionVersionSnapshot = (result) => {
    if (!result || typeof result !== 'object' || !result.id) return null;
    const hasCollectionVersion =
        Object.prototype.hasOwnProperty.call(result, 'collection_version') &&
        result.collection_version !== undefined;
    return {
        resultId: result.id,
        hasCollectionVersion,
        collection_version: hasCollectionVersion ? result.collection_version : undefined
    };
};

const applyVersionSnapshotToResult = (result, snapshot) => {
    if (!result || typeof result !== 'object' || !snapshot || result.id !== snapshot.resultId) {
        return result;
    }
    if (snapshot.hasCollectionVersion) {
        if (
            Object.prototype.hasOwnProperty.call(result, 'collection_version') &&
            result.collection_version === snapshot.collection_version
        ) {
            return result;
        }
        return {
            ...result,
            collection_version: snapshot.collection_version
        };
    }
    if (!Object.prototype.hasOwnProperty.call(result, 'collection_version')) {
        return result;
    }
    const copy = { ...result };
    delete copy.collection_version;
    return copy;
};

const LabRefTooltip = ({ isOpen, anchorEl, paramName, applicableRefText, allRefText, onClose }) => {
    const [style, setStyle] = useState({});

    useEffect(() => {
        if (!isOpen || !anchorEl) return;
        const updatePosition = () => {
            const rect = anchorEl.getBoundingClientRect();
            const tooltipWidth = 255; 
            
            let left = rect.left + rect.width / 2 - tooltipWidth / 2;
            
            if (left < 10) {
                left = 10;
            } else if (left + tooltipWidth > window.innerWidth - 10) {
                left = window.innerWidth - tooltipWidth - 10;
            }
            
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;
            
            if (spaceBelow > 200 || spaceBelow > spaceAbove) {
                setStyle({
                    top: `${rect.bottom + 10 + window.scrollY}px`,
                    left: `${left + window.scrollX}px`,
                    position: 'absolute',
                    zIndex: 99999
                });
            } else {
                setStyle({
                    top: `${rect.top - 10 + window.scrollY}px`,
                    left: `${left + window.scrollX}px`,
                    position: 'absolute',
                    zIndex: 99999,
                    transform: 'translateY(-100%)'
                });
            }
        };
        
        updatePosition();
        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', updatePosition, true);
        
        return () => {
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
        };
    }, [isOpen, anchorEl]);

    if (!isOpen || !anchorEl || !style.top) return null;

    const safeParamName = (paramName || '').trim().toLowerCase();
    const lines = (allRefText || '').split('\n').filter(l => {
        const trimmed = l.trim();
        return trimmed !== '' && trimmed.toLowerCase() !== safeParamName;
    });
    
    const applicableTrimmed = (applicableRefText || '').trim();

    return createPortal(
        <div 
            className="lab-custom-tooltip-portal"
            style={{
                ...style,
                width: '255px',
                backgroundColor: '#e2e8f0',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                boxShadow: '0 4px 8px rgba(0, 0, 0, 0.05)',
                display: 'flex',
                flexDirection: 'column',
                color: '#334155',
                fontSize: '10px',
                pointerEvents: 'none'
            }}
        >
            <div style={{ padding: '10px 10px 4px 10px', fontWeight: 600, fontSize: '11px', color: '#1e293b' }}>
                {paramName || 'REFERÊNCIA'}
            </div>
            
            <div style={{ padding: '4px 10px 10px 10px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                {lines.map((line, idx) => {
                    const isApplicable = line.trim() === applicableTrimmed && applicableTrimmed !== '';
                    return (
                        <div key={idx} style={{ 
                            display: 'flex', 
                            gap: '6px',
                            fontWeight: isApplicable ? 600 : 400,
                            color: isApplicable ? '#1e293b' : '#475569',
                            lineHeight: '1.3'
                        }}>
                            {isApplicable ? <span>•</span> : <span style={{ opacity: 0 }}>•</span>}
                            <span>{line}</span>
                        </div>
                    );
                })}
            </div>
        </div>,
        document.body
    );
};

const EXAM_STATUS_CONFIG = {
  PENDENTE: {
    label: 'PENDENTE',
    className: 'status-pendente'
  },
  DIGITADO: {
    label: 'DIGITADO',
    className: 'status-digitado'
  },
  CONFERIDO: {
    label: 'CONFERIDO',
    className: 'status-conferido'
  },
  LIBERADO: {
    label: 'LIBERADO',
    className: 'status-liberado'
  },
  AGUARDANDO_RECOLETA: {
    label: 'AGUARDANDO RECOLETA',
    className: 'status-pendente'
  },
  CANCELADO: {
    label: 'CANCELADO',
    className: 'status-cancelado'
  }
};

const LaboratorioResultados = () => {
    const [loading, setLoading] = useState(true);
    const [attendances, setAttendances] = useState([]); // This stores the full data when an attendance is selected
    const [selectedExamId, setSelectedExamId] = useState(null);
    const [selectedExamVersionSnapshot, setSelectedExamVersionSnapshot] = useState(null);
    const [formValues, setFormValues] = useState({});
    const [initialFormValues, setInitialFormValues] = useState({});
    const [pendingNavigation, setPendingNavigation] = useState(null);
    const [showUnsavedModal, setShowUnsavedModal] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveStatus, setSaveStatus] = useState('idle'); // 'idle' | 'saving' | 'success' | 'error'
    const [feedbackMsg, setFeedbackMsg] = useState(null);
    const [activeTooltip, setActiveTooltip] = useState(null);
    const tooltipTimeoutRef = useRef(null);
    const [missingFields, setMissingFields] = useState([]);
    const [showReopenModal, setShowReopenModal] = useState(false);
    const [reopeningResult, setReopeningResult] = useState(false);
    const [showGerenciarExamesModal, setShowGerenciarExamesModal] = useState(false);
    const [showRecoletaModal, setShowRecoletaModal] = useState(false);
    const [recoletaModalTarget, setRecoletaModalTarget] = useState(null);
    const [isEditingOrigin, setIsEditingOrigin] = useState(false);
    const [newOriginValue, setNewOriginValue] = useState('');
    const [updatingOrigin, setUpdatingOrigin] = useState(false);
    const [originSearchText, setOriginSearchText] = useState('');
    const [isOriginDropdownOpen, setIsOriginDropdownOpen] = useState(false);
    const [originHighlightedIndex, setOriginHighlightedIndex] = useState(-1);
    const originRef = useRef(null);
    const [generalObservation, setGeneralObservation] = useState('');
    const [initialGeneralObservation, setInitialGeneralObservation] = useState('');
    const [selectedAnalyzer, setSelectedAnalyzer] = useState(null);
    const [isAnalyzerChanged, setIsAnalyzerChanged] = useState(false);
    const generalObsRef = useRef(null);
    const inputRefs = useRef([]);
    const lastFocusedExamRef = useRef(null);
    const shouldScrollToTopRef = useRef(false);
    const examTopRef = useRef(null);

    const [isEditingProtocol, setIsEditingProtocol] = useState(false);
    const [directProtocolValue, setDirectProtocolValue] = useState('');
    const directProtocolRef = useRef(null);

    const [isEditingPatientCode, setIsEditingPatientCode] = useState(false);
    const [directPatientCodeValue, setDirectPatientCodeValue] = useState('');
    const directPatientCodeRef = useRef(null);

    const [disambiguationOptions, setDisambiguationOptions] = useState(null);
    const [navigatingDirection, setNavigatingDirection] = useState(null); // 'prev' | 'next' | null
    const [isTransitioningAttendance, setIsTransitioningAttendance] = useState(false);
    const navigatingLockRef = useRef(false);
    const initialSearchDoneRef = useRef(false);

    const location = useLocation();
    const { authUser, tenantLink, isSuperAdmin, loading: authLoading } = useAuth();
    const currentUserRole = isSuperAdmin ? 'SUPERADMIN' : String(tenantLink?.role || tenantLink?.profile || '').trim().toUpperCase();
    const canReopenReleasedResult = [
        'SUPERADMIN', 'ADMIN', 'GESTOR', 'ADMINISTRADOR', 'RECEPCAO', 'TECNICO', 'BANCADA', 'OPERADOR'
    ].includes(currentUserRole) || Boolean(isSuperAdmin);
    
    const [searchFilters, setSearchFilters] = useState({
        date: location.state?.attendanceDate || '',
        protocol: location.state?.protocolNumber
            ? formatProtocolDisplay(location.state.protocolNumber, location.state.protocolNumber)
            : '',
        patient: '',
        patient_code: '',
        status: 'Em digitação',
        sector: '',
        attendance_origin: ''
    });
    const [activeCategory, setActiveCategory] = useState(LAB_EXAM_CATEGORIES.GERAIS);
    const activeCategoryRef = useRef(LAB_EXAM_CATEGORIES.GERAIS);
    const searchRequestIdRef = useRef(0);
    const detailRequestIdRef = useRef(0);
    const selectedExamIdRef = useRef(null);
    const examSelectionSeqRef = useRef(0);
    const activeSearchFiltersRef = useRef(searchFilters);
    const [searchResults, setSearchResults] = useState(null);
    const [selectedAttendance, setSelectedAttendance] = useState(null);
    const [nextCursor, setNextCursor] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [loadMoreError, setLoadMoreError] = useState(null);
    const [loadingSearch, setLoadingSearch] = useState(false);
    const sentinelRef = useRef(null);
    const resultsListRef = useRef(null);

    const currentTenantId = tenantLink?.tenant_id || tenantLink?.id || selectedAttendance?.tenant_id || attendances[0]?.tenant_id;
    const currentAttendance = attendances[0] || {};
    const resultados = currentAttendance.resultados ? [...currentAttendance.resultados].sort((a, b) => {
        const isHemoA = String(a.exameCodigo || a.exame_codigo || '').trim().toUpperCase() === 'HEMO';
        const isHemoB = String(b.exameCodigo || b.exame_codigo || '').trim().toUpperCase() === 'HEMO';
        if (isHemoA && !isHemoB) return -1;
        if (!isHemoA && isHemoB) return 1;

        const sectorA = String(a.exameSetor || '').toLowerCase();
        const sectorB = String(b.exameSetor || '').toLowerCase();
        if (sectorA < sectorB) return -1;
        if (sectorA > sectorB) return 1;

        const codeA = String(a.exameCodigo || a.exame_codigo || '').toLowerCase();
        const codeB = String(b.exameCodigo || b.exame_codigo || '').toLowerCase();
        if (codeA < codeB) return -1;
        if (codeA > codeB) return 1;
        
        return (a.id || 0) - (b.id || 0);
    }) : [];
    const attendanceExams = resultados;
    const currentExamIndex = attendanceExams.findIndex(exam => exam.id === selectedExamId);
    const baseSelectedResult = resultados.find(r => r.id === selectedExamId);
    const selectedResult = useMemo(() => {
        if (!baseSelectedResult) return {};
        return applyVersionSnapshotToResult(baseSelectedResult, selectedExamVersionSnapshot);
    }, [baseSelectedResult, selectedExamVersionSnapshot]);
    const selectedExamCode = String(selectedResult.exameCodigo || '').trim().toUpperCase();
    const isHemo = selectedExamCode === 'HEMO';
    const isUri = isUriExam(selectedExamCode);
    const isCitologia = isCitologiaExam(selectedExamCode);
    const isCompactExam = Boolean(selectedResult.id) && !isHemo && !isCitologia;
    const statusSelectedResult = String(selectedResult.status || '').toUpperCase();
    const normalizedStatus = String(selectedResult.status || '').trim().toUpperCase();
    const isPendente = normalizedStatus === 'PENDENTE';
    const isDigitado = normalizedStatus === 'DIGITADO';
    const canEditResult = (isPendente || isDigitado) && canWriteLaboratorio(currentUserRole);
    const isReadOnly = !canEditResult;
    const recoletaFeatureEnabled = isLabRecoletaEnabled();
    // A versão pertence ao formulário carregado, nunca à versão consultada na gravação.
    const getExpectedCollectionVersion = (resultId) => {
        const snapshot = selectedExamVersionSnapshot;
        if (loading || selectedExamIdRef.current !== resultId ||
            snapshot?.resultId !== resultId || !snapshot.hasCollectionVersion ||
            !Number.isInteger(snapshot.collection_version) || snapshot.collection_version < 0 ||
            baseSelectedResult?.id !== resultId ||
            baseSelectedResult.collection_version !== snapshot.collection_version) {
            throw new Error('Versão da coleta indisponível ou alterada. Recarregue o exame antes de continuar.');
        }
        return snapshot.collection_version;
    };
    const canSolicitarRecoleta =
        recoletaFeatureEnabled &&
        canWriteLaboratorio(currentUserRole) &&
        canExamRequestRecoleta(selectedResult);

    useEffect(() => {
        if (authLoading || initialSearchDoneRef.current) return;
        initialSearchDoneRef.current = true;
        handleSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authLoading]);

    const clearSelectedExamSelection = (invalidateDetailRequest = false) => {
        if (invalidateDetailRequest) {
            detailRequestIdRef.current += 1;
        }
        examSelectionSeqRef.current += 1;
        selectedExamIdRef.current = null;
        setSelectedExamId(null);
        setSelectedExamVersionSnapshot(null);
    };

    const handleFilterKeyDown = (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            handleSearch();
        }
    };

    const executeSearch = async ({ overrideDate, keepSelectedAttendance = false, filtersOverride = null, categoryOverride = null } = {}) => {
        const requestId = ++searchRequestIdRef.current;
        const targetCategory = categoryOverride || activeCategoryRef.current;
        try {
            setLoadingSearch(true);
            setLoadMoreError(null);
            if (!keepSelectedAttendance) {
                setLoading(true);
            }

            const activeFilters = filtersOverride || searchFilters;
            const finalDate = overrideDate !== undefined ? overrideDate : activeFilters.date;

            const filtros = {
                dataInicial: finalDate,
                protocolo: activeFilters.protocol ? activeFilters.protocol.trim() : undefined,
                paciente: activeFilters.patient,
                patient_code: activeFilters.patient_code ? activeFilters.patient_code.trim() : undefined,
                status: activeFilters.status,
                attendance_origin: activeFilters.attendance_origin,
                categoria: targetCategory,
                tenantId: currentTenantId || null
            };

            activeSearchFiltersRef.current = filtros;

            console.debug('[LAB][RESULTADOS] Executando busca progressiva inicial', filtros);

            const result = await laboratorioResultadosService.buscarAtendimentosProgressivos({
                filtros,
                cursor: 0,
                limit: 20
            });

            if (requestId !== searchRequestIdRef.current || targetCategory !== activeCategoryRef.current) {
                return null;
            }

            const items = result?.items || [];
            setSearchResults(items);
            setNextCursor(result?.nextCursor || 0);
            setHasMore(!!result?.hasMore);

            if (!keepSelectedAttendance) {
                setSelectedAttendance(null);
                setAttendances([]);
                clearSelectedExamSelection(true);
                setFormValues({});
            }

            return result;
        } catch (error) {
            if (requestId !== searchRequestIdRef.current) return null;
            console.error("Erro ao buscar atendimentos", error);
            setFeedbackMsg({ type: 'error', text: 'Não foi possível buscar os atendimentos. Tente novamente.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
            setSearchResults([]);
            setHasMore(false);
        } finally {
            if (requestId === searchRequestIdRef.current) {
                setLoadingSearch(false);
                setLoading(false);
            }
        }
    };

    const handleSearch = (overrideDate) => {
        const isEvent = overrideDate && typeof overrideDate === 'object' && 'nativeEvent' in overrideDate;
        const finalDate = (overrideDate !== undefined && !isEvent) ? overrideDate : undefined;
        executeSearch({ overrideDate: finalDate, keepSelectedAttendance: false });
    };

    const handleLoadMore = async () => {
        if (loadingSearch || loadingMore || !hasMore || loadMoreError) return;
        if (!searchResults || searchResults.length === 0) return;

        const requestId = searchRequestIdRef.current;
        const targetCategory = activeCategoryRef.current;

        try {
            setLoadingMore(true);
            setLoadMoreError(null);

            const filtros = activeSearchFiltersRef.current || {
                dataInicial: searchFilters.date,
                protocolo: searchFilters.protocol ? searchFilters.protocol.trim() : undefined,
                paciente: searchFilters.patient,
                patient_code: searchFilters.patient_code ? searchFilters.patient_code.trim() : undefined,
                status: searchFilters.status,
                attendance_origin: searchFilters.attendance_origin,
                categoria: targetCategory,
                tenantId: currentTenantId || null
            };

            const result = await laboratorioResultadosService.buscarAtendimentosProgressivos({
                filtros,
                cursor: nextCursor,
                limit: 20
            });

            if (requestId !== searchRequestIdRef.current || targetCategory !== activeCategoryRef.current) {
                return;
            }

            const newItems = result?.items || [];
            setSearchResults(prev => {
                const currentList = prev || [];
                const existingIds = new Set(currentList.map(item => item.id));
                const filteredNew = newItems.filter(item => !existingIds.has(item.id));
                return [...currentList, ...filteredNew];
            });

            setNextCursor(result?.nextCursor || 0);
            setHasMore(!!result?.hasMore);
        } catch (error) {
            if (requestId !== searchRequestIdRef.current) return;
            console.error("Erro ao carregar mais atendimentos:", error);
            setLoadMoreError('Não foi possível carregar mais atendimentos.');
        } finally {
            if (requestId === searchRequestIdRef.current) {
                setLoadingMore(false);
            }
        }
    };

    useEffect(() => {
        const sentinelEl = sentinelRef.current;
        if (!sentinelEl) return;
        if (loadingSearch || loadingMore || !hasMore || loadMoreError) return;
        if (!searchResults || searchResults.length === 0) return;

        const observer = new IntersectionObserver(
            (entries) => {
                const first = entries[0];
                if (first && first.isIntersecting) {
                    handleLoadMore();
                }
            },
            {
                root: null,
                rootMargin: '300px',
                threshold: 0.1
            }
        );

        observer.observe(sentinelEl);

        return () => {
            observer.disconnect();
        };
    }, [loadingSearch, loadingMore, hasMore, loadMoreError, searchResults, nextCursor]);

    const handleSelectAttendance = async (att) => {
        if (!att) return;
        lastFocusedExamRef.current = null;
        setShowRecoletaModal(false);
        setRecoletaModalTarget(null);
        setIsTransitioningAttendance(true);
        setAttendances([]);
        clearSelectedExamSelection(true);
        setFormValues({});
        setInitialFormValues({});
        setGeneralObservation('');
        setInitialGeneralObservation('');
        setSelectedAttendance(att);
        await carregarDados({
            attendanceId: att.id,
            tenantId: att.tenant_id || currentTenantId || null,
            protocolNumber: att.protocol_number
        });
    };

    const carregarDados = async (targetRef, currentSelectedId = selectedExamId, targetExamCode = null) => {
        const requestId = ++detailRequestIdRef.current;
        const targetCategory = activeCategoryRef.current;
        const selectionSeqAtStart = examSelectionSeqRef.current;
        try {
            setLoading(true);
            const isObjRef = targetRef !== null && typeof targetRef === 'object';
            const resolvedAttendanceId = isObjRef
                ? (targetRef.attendanceId || targetRef.id || null)
                : (selectedAttendance?.id || currentAttendance?.id || null);
            const resolvedTenantId = isObjRef
                ? (targetRef.tenantId || targetRef.tenant_id || currentTenantId || null)
                : (selectedAttendance?.tenant_id || currentAttendance?.tenant_id || currentTenantId || null);
            const protocolToSearch = isObjRef
                ? (targetRef.protocolNumber || targetRef.protocol_number || null)
                : (targetRef || selectedAttendance?.protocol_number || currentAttendance?.protocol_number || null);

            if (!resolvedAttendanceId && !protocolToSearch) {
                return [];
            }
            const data = await laboratorioResultadosService.getResultadosPendentes(protocolToSearch, {
                attendanceId: resolvedAttendanceId,
                tenantId: resolvedTenantId,
                categoria: targetCategory
            });

            if (requestId !== detailRequestIdRef.current || targetCategory !== activeCategoryRef.current) {
                return [];
            }

            setAttendances(data);
            if (data.length > 0) {
                setSelectedAttendance(prev => (prev ? { ...prev, ...data[0] } : data[0]));
            }
            
            // Se já tem um selecionado e ele existe, mantém. Se não, aplica ordenação e pega o primeiro pendente.
            if (data.length > 0 && data[0].resultados && data[0].resultados.length > 0) {
                const sortedResultados = [...data[0].resultados].sort((a, b) => {
                    const isHemoA = String(a.exameCodigo || a.exame_codigo || '').trim().toUpperCase() === 'HEMO';
                    const isHemoB = String(b.exameCodigo || b.exame_codigo || '').trim().toUpperCase() === 'HEMO';
                    if (isHemoA && !isHemoB) return -1;
                    if (!isHemoA && isHemoB) return 1;

                    const sectorA = String(a.exameSetor || '').toLowerCase();
                    const sectorB = String(b.exameSetor || '').toLowerCase();
                    if (sectorA < sectorB) return -1;
                    if (sectorA > sectorB) return 1;

                    const codeA = String(a.exameCodigo || a.exame_codigo || '').toLowerCase();
                    const codeB = String(b.exameCodigo || b.exame_codigo || '').toLowerCase();
                    if (codeA < codeB) return -1;
                    if (codeA > codeB) return 1;
                    
                    return 0;
                });

                const userSwitchedExamDuringLoad =
                    examSelectionSeqRef.current !== selectionSeqAtStart &&
                    selectedExamIdRef.current !== null;

                if (userSwitchedExamDuringLoad && checkUnsavedChanges()) {
                    const stillExists = sortedResultados.some(r => r.id === selectedExamIdRef.current);
                    if (stillExists) {
                        return data;
                    }
                }

                const effectiveSelectedId = userSwitchedExamDuringLoad
                    ? selectedExamIdRef.current
                    : currentSelectedId;

                let toSelect = null;
                if (!userSwitchedExamDuringLoad && targetExamCode) {
                    toSelect = sortedResultados.find(r => r.exameCodigo === targetExamCode);
                } else if (effectiveSelectedId) {
                    toSelect = sortedResultados.find(r => r.id === effectiveSelectedId);
                }
                
                if (!toSelect) {
                    toSelect = sortedResultados.find(r => !['DIGITADO', 'LIBERADO'].includes(String(r.status || '').trim().toUpperCase()));
                    if (!toSelect) {
                        toSelect = sortedResultados[0];
                    }
                }

                selecionarExame(toSelect);
            } else {
                clearSelectedExamSelection(false);
                setFormValues({});
                setInitialFormValues({});
            }
            
            return data;
        } catch (error) {
            if (requestId !== detailRequestIdRef.current) return [];
            console.error("Erro ao buscar exames", error);
            setFeedbackMsg({ type: 'error', text: 'Não foi possível carregar os dados do atendimento.' });
            setTimeout(() => setFeedbackMsg(null), 3500);
            setSelectedAttendance(prev => (attendances.length === 0 ? null : prev));
        } finally {
            if (requestId === detailRequestIdRef.current) {
                setLoading(false);
                setIsTransitioningAttendance(false);
                setNavigatingDirection(null);
                navigatingLockRef.current = false;
            }
        }
    };


    const selecionarExame = (result) => {
        examSelectionSeqRef.current += 1;
        selectedExamIdRef.current = result?.id || null;
        setSelectedExamId(result.id);
        setSelectedExamVersionSnapshot(extractCollectionVersionSnapshot(result));
        inputRefs.current = [];
        
        // Equipamento inicial do resultado
        const isNewUntyped = isNewUntypedLabResult(result);
        const initialAnalyzer = resolveInitialAnalyzer(result, {
            tenantId: currentTenantId || result?.tenant_id,
            userId: authUser?.id
        });
        const shouldApplyInitialAnalyzerReferences = isNewUntyped && Boolean(initialAnalyzer);

        setSelectedAnalyzer(initialAnalyzer);
        setIsAnalyzerChanged(false);

        const initialForm = {};
        if (result && result.structuredValues) {
            result.structuredValues.forEach(v => {
                let vNum = v.value_numeric;
                const code = String(v.parameter_code || v.code || '').toUpperCase();
                
                if (code === 'PLASMOCITOS') {
                    if (vNum === null || vNum === undefined || String(vNum).trim() === '') {
                        vNum = '00';
                    } else {
                        const trimmed = String(vNum).trim();
                        if (/^\d$/.test(trimmed)) {
                            vNum = '0' + trimmed;
                        }
                    }
                }

                if (v.result_type === 'NUMERICO' && vNum !== null && vNum !== undefined) {
                    if (HEMO_INTEGER_COUNT_CODES.has(code)) {
                        vNum = String(vNum).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
                    } else if (isEritrogramaParameter(code)) {
                        vNum = formatEritrogramaDecimal(vNum);
                    }
                }

                const resolvedRefText = shouldApplyInitialAnalyzerReferences
                    ? resolveAnalyzerReferenceText(v, initialAnalyzer, result?.analyzerReferences, result?.exam_id)
                    : v.reference_text;

                initialForm[v.parameter_id] = {
                    ...v,
                    value_numeric: vNum,
                    reference_text: resolvedRefText
                };
            });
        }
        
        let activeForm = { ...initialForm };
        const examCode = String(result?.exameCodigo || '').toUpperCase();
        if (examCode === 'HEMO') {
            activeForm = applyHemoCalculations(activeForm);
        } else if (examCode === 'BIL') {
            activeForm = applyBilCalculations(activeForm);
        } else if (isUriExam(examCode)) {
            if (!hasPersistedUriResults(result)) {
                activeForm = applyUriInitialValues(activeForm, result?.structuredValues || []);
            }
        } else if (examCode === 'GSRH') {
            const dFracoParam = result?.structuredValues?.find(v => {
                const name = String(v.parameter_name || v.name || '').toUpperCase();
                return name.includes('VARIANTE') || name.includes('D FRACO');
            });
            if (dFracoParam) {
                const pid = dFracoParam.parameter_id;
                const currentText = activeForm[pid]?.value_text;
                if (currentText === null || currentText === undefined || String(currentText).trim() === '') {
                    activeForm[pid] = { ...activeForm[pid], value_text: 'NÃO REALIZAMOS' };
                }
            }
        }
        
        const obs = result?.general_observation || '';
        setGeneralObservation(obs);
        setInitialGeneralObservation(obs);

        setFormValues(activeForm);
        setInitialFormValues(activeForm);
    };

    const handleAnalyzerChange = (newAnalyzer) => {
        setSelectedAnalyzer(newAnalyzer);
        setIsAnalyzerChanged(true);

        const examRefs = selectedResult?.analyzerReferences || [];
        const targetExamId = selectedResult?.exam_id || null;

        setFormValues(prevForm => {
            const nextForm = { ...prevForm };
            Object.keys(nextForm).forEach(paramId => {
                const currentParam = nextForm[paramId];
                if (!currentParam) return;

                const newRefText = resolveAnalyzerReferenceText(
                    currentParam,
                    newAnalyzer,
                    examRefs,
                    targetExamId
                );

                nextForm[paramId] = {
                    ...currentParam,
                    reference_text: newRefText
                };
            });
            return nextForm;
        });
    };

    const checkUnsavedChanges = () => {
        return JSON.stringify(formValues) !== JSON.stringify(initialFormValues) || generalObservation !== initialGeneralObservation || isAnalyzerChanged;
    };

    const executePatientNavigation = async (targetAttendance, targetExamCode) => {
        if (!targetAttendance) return;
        lastFocusedExamRef.current = null;
        setShowRecoletaModal(false);
        setRecoletaModalTarget(null);
        // Limpa imediatamente os dados clínicos do atendimento anterior para não exibi-los sob o protocolo de destino
        setIsTransitioningAttendance(true);
        setAttendances([]);
        clearSelectedExamSelection(true);
        setFormValues({});
        setInitialFormValues({});
        setGeneralObservation('');
        setInitialGeneralObservation('');
        setSelectedAnalyzer(null);
        setIsAnalyzerChanged(false);
        setSelectedAttendance(targetAttendance);
        shouldScrollToTopRef.current = true;
        await carregarDados(
            {
                attendanceId: targetAttendance.id || targetAttendance.attendance_id || null,
                tenantId: targetAttendance.tenant_id || currentTenantId || null,
                protocolNumber: targetAttendance.protocol_number || null
            },
            null,
            targetExamCode
        );
    };

    const handleNavigatePatient = async (direction) => {
        const currentAttendanceId = currentAttendance?.id || selectedAttendance?.id;
        if (!selectedAttendance || !currentAttendanceId || navigatingLockRef.current || loading || saving) return;

        navigatingLockRef.current = true;
        setNavigatingDirection(direction);

        const targetCategory = activeCategoryRef.current;
        const effectiveTenantId = currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null;
        const requestId = ++detailRequestIdRef.current;
        
        try {
            const vizinho = await laboratorioResultadosService.getVizinhoAttendance(currentAttendanceId, direction, {
                categoria: targetCategory,
                tenantId: effectiveTenantId
            });

            if (requestId !== detailRequestIdRef.current || targetCategory !== activeCategoryRef.current) {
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

            const targetAtt = {
                id: vizinho.attendance_id,
                tenant_id: effectiveTenantId,
                protocol_number: vizinho.protocol_number
            };

            if (checkUnsavedChanges()) {
                setPendingNavigation({
                    type: 'patient_global',
                    direction,
                    targetAttendance: targetAtt,
                    targetProtocol: vizinho.protocol_number,
                    targetExamCode: selectedResult?.exameCodigo
                });
                setShowUnsavedModal(true);
                setNavigatingDirection(null);
                navigatingLockRef.current = false;
                return;
            }

            await executePatientNavigation(targetAtt, selectedResult?.exameCodigo);
        } catch (error) {
            console.error('Erro ao navegar por protocolo:', error);
            if (requestId === detailRequestIdRef.current) {
                setFeedbackMsg({ type: 'error', text: 'Não foi possível consultar o protocolo adjacente.' });
                setTimeout(() => setFeedbackMsg(null), 3500);
                setNavigatingDirection(null);
                setIsTransitioningAttendance(false);
                navigatingLockRef.current = false;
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
        setIsTransitioningAttendance(false);
        lastFocusedExamRef.current = null;
        setSelectedAttendance(null);
        setAttendances([]);
        clearSelectedExamSelection(false);
        setFormValues({});
        setInitialFormValues({});
        setGeneralObservation('');
        setInitialGeneralObservation('');
        setSelectedAnalyzer(null);
        setIsAnalyzerChanged(false);
        setFeedbackMsg(null);
        setSaveStatus('idle');
        setIsEditingOrigin(false);
        setIsEditingProtocol(false);
        setIsEditingPatientCode(false);
        setDisambiguationOptions(null);
        setShowRecoletaModal(false);
        setRecoletaModalTarget(null);
        setSearchResults(null);
        setNextCursor(0);
        setHasMore(false);
        executeSearch({ keepSelectedAttendance: false, categoryOverride: targetCategory });
    };

    const handleCategoryTabClick = (targetCategory) => {
        if (targetCategory === activeCategory || saving) return;
        if (selectedAttendance && checkUnsavedChanges()) {
            setPendingNavigation({ type: 'category_tab', targetCategory });
            setShowUnsavedModal(true);
            return;
        }
        applyCategorySwitch(targetCategory);
    };

    const handleSelectExamWithCheck = (result, skipUnsavedCheck = false) => {
        if (!result) return;
        if (!skipUnsavedCheck && (saving || reopeningResult)) return;
        if (!skipUnsavedCheck && checkUnsavedChanges()) {
            setPendingNavigation(result);
            setShowUnsavedModal(true);
        } else {
            lastFocusedExamRef.current = null;
            selecionarExame(result);
        }
    };

    const handleBackToSearch = () => {
        if (checkUnsavedChanges()) {
            setPendingNavigation('back_to_search');
            setShowUnsavedModal(true);
        } else {
            lastFocusedExamRef.current = null;
            setShowRecoletaModal(false);
            setRecoletaModalTarget(null);
            setSelectedAttendance(null);
            setAttendances([]);
            clearSelectedExamSelection(true);
            setFormValues({});
            setInitialFormValues({});
            setGeneralObservation('');
            setInitialGeneralObservation('');
        }
    };

    const confirmNavigation = () => {
        if (pendingNavigation === 'back_to_search') {
            setShowRecoletaModal(false);
            setRecoletaModalTarget(null);
            setSelectedAttendance(null);
            setAttendances([]);
            clearSelectedExamSelection(true);
            setFormValues({});
            setInitialFormValues({});
            setGeneralObservation('');
            setInitialGeneralObservation('');
        } else if (pendingNavigation?.type === 'category_tab') {
            applyCategorySwitch(pendingNavigation.targetCategory);
        } else if (pendingNavigation?.type === 'patient') {
            executePatientNavigation(pendingNavigation.targetAttendance, pendingNavigation.targetExamCode);
        } else if (pendingNavigation?.type === 'patient_global') {
            executePatientNavigation(
                pendingNavigation.targetAttendance || { protocol_number: pendingNavigation.targetProtocol },
                pendingNavigation.targetExamCode
            );
        } else if (pendingNavigation) {
            selecionarExame(pendingNavigation);
        }
        setShowUnsavedModal(false);
        setPendingNavigation(null);
    };

    const cancelNavigation = () => {
        setShowUnsavedModal(false);
        setPendingNavigation(null);
    };

    const handleUpdateOrigin = async (newOrigin) => {
        if (!canWriteLaboratorio(currentUserRole)) return;
        if (!selectedAttendance || !selectedAttendance.id || updatingOrigin) return;

        try {
            setUpdatingOrigin(true);
            await laboratorioResultadosService.updateAttendanceOrigin(selectedAttendance.id, newOrigin);
            
            setAttendances(prev => {
                if (!prev || prev.length === 0) return prev;
                const newAttendances = [...prev];
                newAttendances[0] = {
                    ...newAttendances[0],
                    attendance_origin: newOrigin
                };
                return newAttendances;
            });

            setSelectedAttendance(prev => {
                if (!prev) return prev;
                return {
                    ...prev,
                    attendance_origin: newOrigin
                };
            });

            setSearchResults(prev => {
                if (!prev) return prev;
                return prev.map(att => att.id === selectedAttendance.id ? { ...att, attendance_origin: newOrigin } : att);
            });

            setIsEditingOrigin(false);
            setFeedbackMsg({ type: 'success', text: 'Origem alterada com sucesso.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
        } catch (error) {
            console.error("Erro ao atualizar origem:", error);
            setFeedbackMsg({ type: 'error', text: 'Não foi possível alterar a origem. Tente novamente.' });
            setTimeout(() => setFeedbackMsg(null), 3000);
        } finally {
            setUpdatingOrigin(false);
        }
    };

    const openResolvedAttendanceWithCheck = (att) => {
        if (!att) return;
        setDisambiguationOptions(null);
        setIsEditingProtocol(false);
        setIsEditingPatientCode(false);

        const targetAtt = {
            id: att.id,
            tenant_id: att.tenant_id || currentTenantId || null,
            protocol_number: att.protocol_number
        };

        if (checkUnsavedChanges()) {
            setPendingNavigation({
                type: 'patient_global',
                targetAttendance: targetAtt,
                targetProtocol: att.protocol_number,
                targetExamCode: selectedResult?.exameCodigo
            });
            setShowUnsavedModal(true);
            return;
        }

        executePatientNavigation(targetAtt, selectedResult?.exameCodigo);
    };

    const handleDirectProtocolSubmit = async () => {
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
        const effectiveTenantId = currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null;
        const requestId = ++detailRequestIdRef.current;

        try {
            setLoading(true);
            const result = await laboratorioResultadosService.buscarAtendimentosProgressivos({
                filtros: {
                    protocolo: rawTerm,
                    status: 'Todos',
                    categoria: targetCategory,
                    tenantId: effectiveTenantId
                },
                cursor: 0,
                limit: 25
            });

            if (requestId !== detailRequestIdRef.current || targetCategory !== activeCategoryRef.current) {
                return;
            }

            const matches = result?.items || [];
            if (matches.length === 1) {
                setLoading(false);
                openResolvedAttendanceWithCheck(matches[0]);
            } else if (matches.length > 1) {
                setIsEditingProtocol(false);
                setLoading(false);
                setDisambiguationOptions({
                    title: 'Selecione o protocolo desejado',
                    subtitle: `Foram encontrados ${matches.length} atendimentos correspondentes a "${rawTerm}" nesta categoria:`,
                    items: matches
                });
            } else {
                const categoryLabel = targetCategory === LAB_EXAM_CATEGORIES.CITOLOGIA ? 'Citologia' : 'Exames gerais';
                setFeedbackMsg({ type: 'error', text: `Protocolo não encontrado ou sem exames de ${categoryLabel}.` });
                setTimeout(() => setFeedbackMsg(null), 3500);
                setLoading(false);
                if (directProtocolRef.current) {
                    directProtocolRef.current.focus();
                    directProtocolRef.current.select();
                }
            }
        } catch (error) {
            console.error('Erro ao buscar protocolo direto:', error);
            if (requestId === detailRequestIdRef.current) {
                setFeedbackMsg({ type: 'error', text: 'Erro ao buscar protocolo.' });
                setTimeout(() => setFeedbackMsg(null), 3000);
                setLoading(false);
            }
        }
    };

    const handleDirectPatientCodeSubmit = async () => {
        if (!directPatientCodeValue || !directPatientCodeValue.trim()) {
            setIsEditingPatientCode(false);
            return;
        }

        const code = directPatientCodeValue.trim();
        const targetCategory = activeCategoryRef.current;
        const effectiveTenantId = currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null;
        const requestId = ++detailRequestIdRef.current;

        try {
            setLoading(true);
            const result = await laboratorioResultadosService.buscarAtendimentosProgressivos({
                filtros: {
                    patient_code: code,
                    status: 'Todos',
                    categoria: targetCategory,
                    tenantId: effectiveTenantId
                },
                cursor: 0,
                limit: 25
            });

            if (requestId !== detailRequestIdRef.current || targetCategory !== activeCategoryRef.current) {
                return;
            }

            const matches = result?.items || [];
            if (matches.length === 1) {
                setLoading(false);
                openResolvedAttendanceWithCheck(matches[0]);
            } else if (matches.length > 1) {
                setIsEditingPatientCode(false);
                setLoading(false);
                setDisambiguationOptions({
                    title: 'Selecione o atendimento do paciente',
                    subtitle: `O código de paciente "${code}" possui ${matches.length} atendimentos nesta categoria. Escolha o protocolo:`,
                    items: matches
                });
            } else {
                const categoryLabel = targetCategory === LAB_EXAM_CATEGORIES.CITOLOGIA ? 'Citologia' : 'Exames gerais';
                setFeedbackMsg({ type: 'error', text: `Paciente não encontrado ou sem exames de ${categoryLabel}.` });
                setTimeout(() => setFeedbackMsg(null), 3500);
                setLoading(false);
                if (directPatientCodeRef.current) {
                    directPatientCodeRef.current.focus();
                    directPatientCodeRef.current.select();
                }
            }
        } catch (error) {
            console.error('Erro ao buscar paciente direto:', error);
            if (requestId === detailRequestIdRef.current) {
                setFeedbackMsg({ type: 'error', text: 'Erro ao buscar paciente.' });
                setTimeout(() => setFeedbackMsg(null), 3000);
                setLoading(false);
            }
        }
    };

    useEffect(() => {
        if (!selectedExamId || loading || saving) return;

        requestAnimationFrame(() => {
            setTimeout(() => {
                const el = document.getElementById(`exam-item-${selectedExamId}`);
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

                if (shouldScrollToTopRef.current && examTopRef.current) {
                    examTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    shouldScrollToTopRef.current = false;
                }
            }, 100);
        });
    }, [selectedExamId, loading, saving]);

    const focusFirstEditableField = () => {
        if (!inputRefs.current || inputRefs.current.length === 0) return false;

        for (let i = 0; i < inputRefs.current.length; i++) {
            const el = inputRefs.current[i];
            if (el && !el.disabled && !el.readOnly && el.offsetParent !== null) {
                // No HEMO, garantir que o foco inicial caia no primeiro parâmetro real e não em observações morfológicas
                if (isHemo && el.tagName === 'TEXTAREA') {
                    continue;
                }

                el.focus({ preventScroll: true });
                if (typeof el.select === 'function') {
                    el.select();
                }

                requestAnimationFrame(() => {
                    setTimeout(() => {
                        if (document.activeElement === el) {
                            el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
                        }
                    }, 10);
                });
                return true;
            }
        }
        return false;
    };

    useEffect(() => {
        if (!selectedExamId || loading || saving || isReadOnly) return;
        if (showUnsavedModal || showReopenModal || showGerenciarExamesModal || showRecoletaModal) return;

        if (lastFocusedExamRef.current === selectedExamId) return;

        const timer = setTimeout(() => {
            if (showUnsavedModal || showReopenModal || showGerenciarExamesModal || showRecoletaModal) return;

            const focused = focusFirstEditableField();
            if (focused) {
                lastFocusedExamRef.current = selectedExamId;
            }
        }, 50);

        return () => clearTimeout(timer);
    }, [selectedExamId, loading, saving, isReadOnly, showUnsavedModal, showReopenModal, showGerenciarExamesModal, showRecoletaModal]);

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (showRecoletaModal) return;

            if (e.key === 'Escape' && disambiguationOptions) {
                setDisambiguationOptions(null);
                return;
            }

            if (e.key === 'Escape' && showReopenModal && !reopeningResult) {
                setShowReopenModal(false);
                return;
            }

            if (e.key === 'Escape' && showUnsavedModal) {
                cancelNavigation();
                return;
            }

            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                if (showUnsavedModal || disambiguationOptions || showReopenModal || showGerenciarExamesModal || showRecoletaModal) return;

                // Proteção durante a digitação: não navegar se o foco estiver em elementos editáveis
                const target = e.target;
                const tagName = target?.tagName?.toLowerCase();
                const isEditable =
                    tagName === 'input' ||
                    tagName === 'textarea' ||
                    tagName === 'select' ||
                    Boolean(target?.isContentEditable);

                if (isEditable) return;

                // Só navega se houver um atendimento aberto
                if (!selectedAttendance) return;

                if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    handleNavigatePatient('prev');
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    handleNavigatePatient('next');
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [showUnsavedModal, disambiguationOptions, showReopenModal, showGerenciarExamesModal, showRecoletaModal, reopeningResult, selectedAttendance, searchResults, loading, saving, formValues, initialFormValues, selectedResult]);

    const handleTooltipEnter = (e, paramName, applicableRefText, allRefText) => {
        if (tooltipTimeoutRef.current) clearTimeout(tooltipTimeoutRef.current);
        setActiveTooltip({
            anchorEl: e.currentTarget,
            paramName,
            applicableRefText,
            allRefText
        });
    };

    const handleTooltipLeave = () => {
        tooltipTimeoutRef.current = setTimeout(() => {
            setActiveTooltip(null);
        }, 200);
    };

    useEffect(() => {
        const handleKeyDownTooltip = (e) => {
            if (e.key === 'Escape' && activeTooltip) {
                setActiveTooltip(null);
            }
        };
        window.addEventListener('keydown', handleKeyDownTooltip);
        return () => window.removeEventListener('keydown', handleKeyDownTooltip);
    }, [activeTooltip]);

    const goToPreviousExam = () => {
        if (currentExamIndex <= 0) return;
        handleSelectExamWithCheck(attendanceExams[currentExamIndex - 1]);
    };

    const goToNextExam = (options = {}) => {
        if (currentExamIndex < 0 || currentExamIndex >= attendanceExams.length - 1) return;
        handleSelectExamWithCheck(attendanceExams[currentExamIndex + 1], options?.skipUnsavedCheck);
    };

    const handleValueChange = (paramId, field, value) => {
        setFormValues(prev => {
            let next = {
                ...prev,
                [paramId]: {
                    ...prev[paramId],
                    [field]: value
                }
            };
            
            const isHemo = String(selectedResult?.exameCodigo || '').toUpperCase() === 'HEMO';
            const isBil = String(selectedResult?.exameCodigo || '').toUpperCase() === 'BIL';
            if (isHemo && field === 'value_numeric') {
                next = applyHemoCalculations(next);
                
                // Se a soma do leucograma atingiu 100%, limpa aviso anterior de leucograma
                const leucoTotal = calculateLeucogramaTotal(next);
                if (leucoTotal === 100) {
                    setFeedbackMsg(prevMsg => (prevMsg?.text?.includes('leucograma') || prevMsg?.text?.includes('Leucograma')) ? null : prevMsg);
                    setSaveStatus(prevStatus => prevStatus === 'error' ? 'idle' : prevStatus);
                }
            } else if (isBil && field === 'value_numeric') {
                next = applyBilCalculations(next);
            }
            
            return next;
        });

        // Se o usuário altera qualquer valor após erro, restaura o status de salvamento para idle
        if (saveStatus === 'error') {
            setSaveStatus('idle');
        }
    };

    const handleOpenReopenModal = () => {
        if (normalizedStatus !== 'LIBERADO' || !canReopenReleasedResult || reopeningResult) return;
        setShowReopenModal(true);
    };

    const handleOpenRecoletaModal = () => {
        if (!canSolicitarRecoleta || saving || reopeningResult) return;

        const versionSnapshot =
            selectedExamVersionSnapshot && selectedExamVersionSnapshot.resultId === selectedResult.id
                ? selectedExamVersionSnapshot
                : extractCollectionVersionSnapshot(selectedResult);

        setRecoletaModalTarget({
            resultId: selectedResult.id,
            attendanceId: currentAttendance?.id || selectedAttendance?.id || null,
            tenantId: currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null,
            protocolNumber: currentAttendance?.protocol_number || selectedAttendance?.protocol_number || null,
            attendanceExamId: selectedResult.attendance_exam_id || null,
            hasCollectionVersion: Boolean(versionSnapshot?.hasCollectionVersion),
            expectedCollectionVersion: versionSnapshot?.hasCollectionVersion
                ? versionSnapshot.collection_version
                : undefined,
            status: selectedResult.status,
            patientName: currentAttendance?.pacienteNome || selectedAttendance?.pacienteNome || 'Não informado',
            protocolDisplay: formatProtocolDisplay(
                currentAttendance?.protocol_number || selectedAttendance?.protocol_number
            ),
            examCode: selectedResult.exameCodigo || '',
            examName: selectedResult.exameNome || '',
            collectionDate: selectedResult.collection_version > 0 ? (selectedResult.collection_date || null) :
                selectedResult.collection_date ||
                currentAttendance?.collection_date ||
                currentAttendance?.attendance_date ||
                selectedAttendance?.attendance_date ||
                null,
            originStage: RECOLETA_ORIGIN_STAGES.RESULTADOS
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

        const activeAttId = currentAttendance?.id || selectedAttendance?.id || null;
        const targetAttId = targetSnapshot?.attendanceId || null;
        if (targetAttId && activeAttId && activeAttId !== targetAttId) {
            return;
        }

        const activeExamIdBeforeReload = selectedExamIdRef.current;
        const switchedToAnotherDirtyExam =
            Boolean(activeExamIdBeforeReload) &&
            activeExamIdBeforeReload !== targetSnapshot?.resultId &&
            checkUnsavedChanges();

        if (switchedToAnotherDirtyExam) {
            return;
        }

        await carregarDados(
            {
                attendanceId: targetAttId || activeAttId,
                tenantId: targetSnapshot?.tenantId || currentTenantId || null,
                protocolNumber:
                    targetSnapshot?.protocolNumber ||
                    currentAttendance?.protocol_number ||
                    selectedAttendance?.protocol_number ||
                    null
            },
            activeExamIdBeforeReload || targetSnapshot?.resultId || null
        );
    };

    const handleConfirmReopen = async () => {
        if (!selectedResult?.id || reopeningResult) return;
        const targetResultId = selectedResult.id;
        const targetSelectionSeq = examSelectionSeqRef.current;
        const targetDetailReqId = detailRequestIdRef.current;
        const targetCategory = activeCategoryRef.current;

        try {
            setReopeningResult(true);
            setFeedbackMsg(null);

            if (recoletaFeatureEnabled) {
                await laboratorioResultadosService.reabrirResultadoParaCorrecaoVersionado(
                    targetResultId, getExpectedCollectionVersion(targetResultId)
                );
            } else {
                await laboratorioResultadosService.reabrirResultadoParaCorrecao(targetResultId);
            }
            if (
                activeCategoryRef.current !== targetCategory ||
                selectedExamIdRef.current !== targetResultId ||
                examSelectionSeqRef.current !== targetSelectionSeq ||
                detailRequestIdRef.current !== targetDetailReqId
            ) {
                return;
            }
            setShowReopenModal(false);

            await carregarDados(
                {
                    attendanceId: currentAttendance?.id || selectedAttendance?.id || null,
                    tenantId: currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null,
                    protocolNumber: selectedAttendance?.protocol_number || currentAttendance?.protocol_number || null
                },
                targetResultId
            );

            setFeedbackMsg({
                type: 'success',
                text: 'Exame reaberto para correção. Após salvar, ele deverá ser conferido novamente.'
            });
            setTimeout(() => setFeedbackMsg(null), 5000);
        } catch (error) {
            console.error('[LaboratorioResultados] Erro ao reabrir resultado:', error);
            setFeedbackMsg({
                type: 'error',
                text: error?.message || 'Não foi possível reabrir o exame para correção.'
            });
            setTimeout(() => setFeedbackMsg(null), 6000);
        } finally {
            setReopeningResult(false);
        }
    };

    const salvarExameAtual = async () => {
        if (isReadOnly) {
            setFeedbackMsg({
                type: 'error',
                text: 'Este exame está bloqueado. Reabra-o para correção antes de salvar.'
            });
            setTimeout(() => setFeedbackMsg(null), 4000);
            return false;
        }

        if (!selectedExamId) return false;
        const savingExamId = selectedExamId;
        const savingSelectionSeq = examSelectionSeqRef.current;
        const savingDetailReqId = detailRequestIdRef.current;
        const savingCategory = activeCategoryRef.current;

        try {
            const wasDigitado = String(selectedResult?.status || '').trim().toUpperCase() === 'DIGITADO';
            
            setSaving(true);
            setSaveStatus('saving');
            setFeedbackMsg(null);
            
            let hasInvalidNumeric = false;
            let hasInvalidInteger = false;
            let hasInvalidPcr = false;
            const isPCRExam = String(selectedResult?.exameCodigo || '').trim().toUpperCase() === 'PCR';
            const isUri = isUriExam(selectedResult?.exameCodigo);
            const isCitologiaSaving = isCitologiaExam(selectedResult?.exameCodigo);

            const normalizedFormValues = isUri
                ? normalizeUriFormValuesBeforeSave(formValues, selectedResult?.structuredValues || [])
                : formValues;

            const valuesToSave = Object.values(normalizedFormValues).map(v => {
                let vToSend = { ...v, _isPCRExam: isPCRExam };
                if (vToSend.value_text && !isCitologiaSaving) {
                    vToSend.value_text = expandRcText(vToSend.value_text);
                }
                if (isPCRExam) {
                    const rawVal = vToSend.value_text || '';
                    if (rawVal) {
                        const cleanPcr = rawVal.replace('mg/L', '').trim();
                        if (cleanPcr.includes('—')) {
                            const parts = cleanPcr.split('—').map(p => p.trim());
                            if (parts[0] && !/^1\/\d+$/.test(parts[0])) hasInvalidPcr = true;
                        }
                    }
                    return vToSend;
                }
                if (v.result_type === 'NUMERICO' && v.value_numeric !== null && v.value_numeric !== undefined && v.value_numeric !== '') {
                    const str = String(v.value_numeric);
                    const code = String(v.parameter_code || v.code || '').toUpperCase();
                    
                    let normalized = null;
                    if (HEMO_INTEGER_COUNT_CODES.has(code)) {
                        normalized = normalizeIntegerCountInput(str);
                        if (normalized === null) {
                            hasInvalidInteger = true;
                        }
                    } else {
                        const examCode = String(selectedResult?.exameCodigo || '').trim().toUpperCase();
                        let isSpecialFormat = false;

                        if (examCode === 'LATEX') {
                            const latexRegex = /^(<|>|<=|>=)\s*(\d+([.,]\d+)?)$/;
                            const match = str.trim().match(latexRegex);
                            if (match) {
                                const numPart = match[2];
                                if (normalizeLabNumericInput(numPart) !== null) {
                                    isSpecialFormat = true;
                                } else {
                                    hasInvalidNumeric = true;
                                }
                            }
                        } else if (examCode === 'ASO') {
                            const asoOperatorRegex = /^(<)\s*(\d+([.,]\d+)?)$/;
                            const asoDilutionRegex = /^\d+\s*\/\s*\d+\s+\d+([.,]\d+)?$/;
                            const trimmedStr = str.trim();
                            
                            if (asoDilutionRegex.test(trimmedStr)) {
                                isSpecialFormat = true;
                            } else {
                                const match = trimmedStr.match(asoOperatorRegex);
                                if (match) {
                                    const numPart = match[2];
                                    if (normalizeLabNumericInput(numPart) !== null) {
                                        isSpecialFormat = true;
                                    } else {
                                        hasInvalidNumeric = true;
                                    }
                                }
                            }
                        }

                        if (isSpecialFormat) {
                            return { ...vToSend, value_text: str.trim(), value_numeric: null, _saveNumericAsText: true };
                        } else {
                            normalized = normalizeLabNumericInput(str);
                            if (normalized === null) {
                                hasInvalidNumeric = true;
                            }
                        }
                    }
                    
                    // Mantém o valor original se for inválido, para que o erro seja reportado
                    return { ...vToSend, value_numeric: normalized !== null ? normalized : v.value_numeric };
                }
                return vToSend;
            });
            
            if (hasInvalidInteger) {
                setFeedbackMsg({ type: 'error', text: 'Informe uma quantidade inteira válida.' });
                setTimeout(() => setFeedbackMsg(null), 4000);
                setSaveStatus('error');
                return false;
            }
            if (hasInvalidNumeric) {
                setFeedbackMsg({ type: 'error', text: 'Informe um resultado numérico válido.' });
                setTimeout(() => setFeedbackMsg(null), 4000);
                setSaveStatus('error');
                return false;
            }
            if (hasInvalidPcr) {
                setFeedbackMsg({ type: 'error', text: 'Informe a diluição no formato 1/8.' });
                setTimeout(() => setFeedbackMsg(null), 4000);
                setSaveStatus('error');
                return false;
            }

            // Validação do Leucograma — exclusiva para exame HEMO
            const isHemoExam = String(selectedResult?.exameCodigo || '').trim().toUpperCase() === 'HEMO';
            if (isHemoExam) {
                const leucoTotal = calculateLeucogramaTotal(formValues);

                if (leucoTotal !== 100) {
                    const diff = leucoTotal - 100;
                    const diffMsg = diff < 0
                        ? `Faltam ${Math.abs(diff)}%.`
                        : `O total excede 100% em ${diff}%.`;
                    setFeedbackMsg({
                        type: 'error',
                        text: `A soma percentual do leucograma deve ser 100%. Total atual: ${leucoTotal}%. ${diffMsg}`
                    });
                    setTimeout(() => setFeedbackMsg(null), 6000);
                    setSaveStatus('idle');
                    setSaving(false);
                    return false;
                }
            }

            // Validação do Exame BIL (Bilirrubina) — Direta não pode ser maior que Total
            const isBilExam = String(selectedResult?.exameCodigo || '').trim().toUpperCase() === 'BIL';
            if (isBilExam) {
                const paramsByCode = {};
                Object.values(formValues).forEach(p => {
                    const code = String(p.parameter_code || p.code || '').toUpperCase();
                    paramsByCode[code] = p;
                });
                const valTotal = parseBilNumber(paramsByCode['BILIRRUBINA_TOTAL']?.value_numeric);
                const valDireta = parseBilNumber(paramsByCode['BILIRRUBINA_DIRETA']?.value_numeric);

                if (valTotal !== null && valDireta !== null && valDireta > valTotal) {
                    setFeedbackMsg({
                        type: 'error',
                        text: 'A Bilirrubina Direta não pode ser maior que a Bilirrubina Total.'
                    });
                    setTimeout(() => setFeedbackMsg(null), 5000);
                    setSaveStatus('error');
                    setSaving(false);
                    return false;
                }
            }

            // Validate mandatory
            const OPCIONAIS_HEMO = [
                'OBS_ERITROGRAMA', 'OBSERVACOES_ERITROGRAMA', 
                'SERIE_ERITROCITARIA', 'S_ERITROCITARIA', 
                'SERIE_LEUCOCITARIA', 'S_LEUCOCITARIA', 
                'SERIE_PLAQUETARIA', 'S_PLAQUETARIA', 
                'OBS_GERAL', 'OBS_MORFOLOGICAS', 'OBSERVACOES_MORFOLOGICAS', 'OBS_MORFOLOGIA', 'MORFOLOGIA'
            ];
            
            setMissingFields([]);

            const finalGeneralObs = expandRcText(generalObservation);
            if (finalGeneralObs !== generalObservation) {
                setGeneralObservation(finalGeneralObs);
            }

            if (recoletaFeatureEnabled) {
                await laboratorioResultadosService.salvarResultadosVersionado(
                    savingExamId, getExpectedCollectionVersion(savingExamId),
                    valuesToSave, finalGeneralObs, { selectedAnalyzer, isAnalyzerChanged }
                );
            } else {
                await laboratorioResultadosService.salvarResultados(
                    savingExamId, valuesToSave, finalGeneralObs,
                    { selectedAnalyzer, isAnalyzerChanged }
                );
            }

            if (
                activeCategoryRef.current !== savingCategory ||
                selectedExamIdRef.current !== savingExamId ||
                examSelectionSeqRef.current !== savingSelectionSeq ||
                detailRequestIdRef.current !== savingDetailReqId
            ) {
                return false;
            }

            const isLegacyWithoutChoice = !selectedResult?.savedAnalyzer && Boolean(selectedResult?.typed_at) && !isAnalyzerChanged;
            const analyzerToRemember = !isLegacyWithoutChoice ? (selectedAnalyzer || selectedResult?.savedAnalyzer || null) : null;
            if (analyzerToRemember) {
                saveCachedAnalyzer(currentTenantId || selectedResult?.tenant_id, authUser?.id, analyzerToRemember);
            }
            
            const updatedData = await carregarDados(
                {
                    attendanceId: currentAttendance?.id || selectedAttendance?.id || null,
                    tenantId: currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null,
                    protocolNumber: selectedAttendance?.protocol_number || currentAttendance?.protocol_number || null
                },
                savingExamId
            );

            if (activeCategoryRef.current !== savingCategory) {
                return false;
            }
            
            setSaveStatus('success');
            setIsAnalyzerChanged(false);

            const results = updatedData && updatedData.length > 0 && updatedData[0].resultados ? updatedData[0].resultados : [];
            const isPendingStatus = (st) => String(st || 'PENDENTE').trim().toUpperCase() === 'PENDENTE';
            const hasPendente = results.some(r => isPendingStatus(r.status));

            const sortedResults = [...results].sort((a, b) => {
                const isHemoA = String(a.exameCodigo || a.exame_codigo || '').trim().toUpperCase() === 'HEMO';
                const isHemoB = String(b.exameCodigo || b.exame_codigo || '').trim().toUpperCase() === 'HEMO';
                if (isHemoA && !isHemoB) return -1;
                if (!isHemoA && isHemoB) return 1;

                const sectorA = String(a.exameSetor || '').toLowerCase();
                const sectorB = String(b.exameSetor || '').toLowerCase();
                if (sectorA < sectorB) return -1;
                if (sectorA > sectorB) return 1;

                const codeA = String(a.exameCodigo || a.exame_codigo || '').toLowerCase();
                const codeB = String(b.exameCodigo || b.exame_codigo || '').toLowerCase();
                if (codeA < codeB) return -1;
                if (codeA > codeB) return 1;
                
                return (a.id || 0) - (b.id || 0);
            });

            if (hasPendente) {
                const currentIdx = sortedResults.findIndex(r => r.id === savingExamId);
                let nextPendingExam = null;
                for (let i = currentIdx + 1; i < sortedResults.length; i++) {
                    if (isPendingStatus(sortedResults[i].status)) {
                        nextPendingExam = sortedResults[i];
                        break;
                    }
                }
                if (!nextPendingExam) {
                    for (let i = 0; i < currentIdx; i++) {
                        if (isPendingStatus(sortedResults[i].status)) {
                            nextPendingExam = sortedResults[i];
                            break;
                        }
                    }
                }
                
                if (wasDigitado) {
                    setFeedbackMsg({ type: 'success', text: 'Alterações salvas com sucesso.' });
                } else {
                    setFeedbackMsg({ type: 'success', text: 'Resultado salvo com sucesso.' });
                }
                shouldScrollToTopRef.current = true;
                
                if (nextPendingExam) {
                    handleSelectExamWithCheck(nextPendingExam, true);
                } else {
                    goToNextExam({ skipUnsavedCheck: true });
                }
            } else {
                const currentAttendanceId = currentAttendance?.id || selectedAttendance?.id;
                const effectiveTenantId = currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null;
                let vizinho = null;
                if (currentAttendanceId) {
                    try {
                        vizinho = await laboratorioResultadosService.getVizinhoAttendance(currentAttendanceId, 'next', {
                            categoria: activeCategoryRef.current,
                            tenantId: effectiveTenantId
                        });
                    } catch (error) {
                        console.error('[LaboratorioResultados] Erro ao buscar próximo protocolo após salvar:', error);
                    }
                }

                const baseMsg = wasDigitado ? 'Alterações salvas com sucesso.' : 'Resultado salvo com sucesso.';

                if (vizinho && vizinho.attendance_id) {
                    const displayNextProto = formatProtocolDisplay(vizinho.protocol_number);
                    setFeedbackMsg({ type: 'success', text: `${baseMsg} Abrindo próximo protocolo (${displayNextProto})...` });
                    
                    const shouldRemoveFromView = searchFilters.status === 'Em digitação';
                    if (shouldRemoveFromView) {
                        setSearchResults(prev => (prev || []).filter(att => att.id !== selectedAttendance?.id));
                    }
                    
                    shouldScrollToTopRef.current = true;
                    executePatientNavigation(
                        {
                            id: vizinho.attendance_id,
                            tenant_id: effectiveTenantId,
                            protocol_number: vizinho.protocol_number
                        },
                        null
                    );
                } else {
                    setFeedbackMsg({ type: 'success', text: `${baseMsg} Fim da sequência de protocolos.` });
                    shouldScrollToTopRef.current = true;
                }
            }

            setTimeout(() => {
                setFeedbackMsg(null);
                setSaveStatus('idle');
            }, 3000);
            return true;
        } catch (err) {
            console.error('[LaboratorioResultados] Erro ao salvar:', err);
            setSaveStatus('error');
            setFeedbackMsg({ type: 'error', text: recoletaFeatureEnabled
                ? (err?.code === '40001'
                    ? 'A coleta foi alterada ou houve conflito de gravação. Recarregue o exame antes de continuar.'
                    : err?.message || 'Não foi possível gravar o resultado. Atualize o exame.')
                : 'Erro ao salvar resultado. Tente novamente.' });
            
            setTimeout(() => {
                setSaveStatus('idle');
            }, 3000);
            return false;
        } finally {
            setSaving(false);
        }
    };

    
    
    
        
    const advanceToNextInput = (index) => {
        let nextInputIndex = index + 1;
        while (nextInputIndex < inputRefs.current.length) {
            const nextInput = inputRefs.current[nextInputIndex];
            if (nextInput && !nextInput.readOnly && !nextInput.disabled) {
                nextInput.focus({ preventScroll: true });
                if (nextInput.select) nextInput.select();
                
                requestAnimationFrame(() => {
                    setTimeout(() => {
                        nextInput.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
                    }, 10);
                });
                return;
            }
            nextInputIndex++;
        }
        
        // Se não há mais parâmetros editáveis, foca na Observação Geral do Exame
        if (generalObsRef.current && !generalObsRef.current.disabled) {
            generalObsRef.current.focus({ preventScroll: true });
            requestAnimationFrame(() => {
                setTimeout(() => {
                    generalObsRef.current.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
                }, 10);
            });
        }
    };

    const handleResultKeyDown = async (event, index) => {
        if (event.key !== 'Enter') return;
        if (saving) return;
        event.preventDefault();

        const isHemo = String(selectedResult?.exameCodigo || '').toUpperCase() === 'HEMO';
        const isUri = isUriExam(selectedResult?.exameCodigo);
        if (isUri && selectedResult?.structuredValues) {
            const param = selectedResult.structuredValues[index];
            if (param) {
                const paramId = param.id || param.parameter_id;
                const currentVal = formValues[paramId]?.value_text;
                if (typeof currentVal === 'string' && currentVal.trim() !== '') {
                    const expanded = expandUriFieldValue(param, currentVal);
                    if (expanded !== currentVal) {
                        handleValueChange(paramId, 'value_text', expanded);
                    }
                }
            }
        }
        
        // No HEMO, se estiver no final do leucograma ou em plaquetas e a soma for inválida, alertar o operador
        if (isHemo && selectedResult?.structuredValues) {
            const param = selectedResult.structuredValues[index];
            const code = String(param?.parameter_code || param?.code || '').toUpperCase();
            const isLeucoEndOrPlaq = code === 'PLAQUETAS' || code === 'PLASMOCITOS' || code === 'MONOCITOS';
            if (isLeucoEndOrPlaq) {
                const leucoTotal = calculateLeucogramaTotal(formValues);
                if (leucoTotal !== 100) {
                    const diff = leucoTotal - 100;
                    const diffMsg = diff < 0 ? `Faltam ${Math.abs(diff)}%.` : `O total excede 100% em ${diff}%.`;
                    setFeedbackMsg({
                        type: 'error',
                        text: `A soma percentual do leucograma deve ser 100%. Total atual: ${leucoTotal}%. ${diffMsg}`
                    });
                    setTimeout(() => setFeedbackMsg(null), 6000);
                }
            }
        }
        
        advanceToNextInput(index);
    };

    const handleObservationKeyDown = (event, index, paramId) => {
        if (event.key !== 'Enter') return;
        if (event.shiftKey) {
            // Shift + Enter permite nova linha normal no textarea
            return;
        }
        event.preventDefault();
        if (saving) return;

        // Se o valor for "RC", expande imediatamente
        const currentVal = formValues[paramId]?.value_text;
        if (typeof currentVal === 'string' && currentVal.trim().toUpperCase() === 'RC') {
            handleValueChange(paramId, 'value_text', 'Repetido e confirmado');
        }

        advanceToNextInput(index);
    };

    const handleObservationBlur = (paramId) => {
        const currentVal = formValues[paramId]?.value_text;
        if (typeof currentVal === 'string' && currentVal.trim().toUpperCase() === 'RC') {
            handleValueChange(paramId, 'value_text', 'Repetido e confirmado');
        }
    };

    const getSaveButtonText = (defaultText) => {
        if (saveStatus === 'saving') return 'Salvando...';
        if (saveStatus === 'success') return 'Salvo com sucesso';
        if (saveStatus === 'error') return 'Erro ao salvar';
        
        const currentStatus = String(selectedResult?.status || '').trim().toUpperCase();
        return currentStatus === 'DIGITADO' ? 'Salvar alterações' : defaultText;
    };

    const getSaveButtonIcon = () => {
        if (saveStatus === 'saving') return <Loader2 className="animate-spin" size={16} />;
        if (saveStatus === 'success') return <CheckCircle2 size={16} />;
        if (saveStatus === 'error') return <AlertCircle size={16} />;
        return <Save size={16} />;
    };

    const getReadOnlyMessage = (status) => {
        if (recoletaFeatureEnabled && status === 'AGUARDANDO_RECOLETA') return 'Este exame aguarda uma nova coleta. Registre a coleta na aba Recoletas do Atendimento antes de digitar.';
        if (status === 'CONFERIDO' || status === 'AGUARDANDO_LIBERACAO' || status === 'AGUARDANDO LIBERACAO') {
            return 'Este exame já foi conferido e está aguardando a liberação do laudo.';
        }
        if (status === 'LIBERADO' || status === 'LAUDO LIBERADO') {
            return 'Este exame já foi conferido e o laudo foi liberado.';
        }
        if (status === 'CANCELADO') {
            return 'Este exame foi cancelado.';
        }
        return 'Este exame não pode mais ser alterado.';
    };

    // Ação de Enviar para conferência só fica bloqueada se TODOS estiverem liberados/conferidos ou cancelados
    const resultadosAtivosParaConferencia = resultados.filter(item => String(item.status).toUpperCase() !== 'CANCELADO' && (!recoletaFeatureEnabled || String(item.status).toUpperCase() !== 'AGUARDANDO_RECOLETA'));
    const isEnvioConferenciaDisabled = resultadosAtivosParaConferencia.length === 0 || 
        resultadosAtivosParaConferencia.every(item => ['CONFERIDO', 'LIBERADO'].includes(String(item.status).toUpperCase()));

    const ATTENDANCE_STATUS_VISUALS = {
        'Aguardando recoleta': { cssClass: 'status-pendente', border: '#d97706', text: '#b45309' },
        'Sem exames': { cssClass: 'status-warning', border: '#94a3b8', text: '#475569' },
        'Laudo liberado': { cssClass: EXAM_STATUS_CONFIG['LIBERADO'].className, border: '#10b981', text: '#047857' },
        'Liberado': { cssClass: EXAM_STATUS_CONFIG['LIBERADO'].className, border: '#10b981', text: '#047857' },
        'Em digitação': { cssClass: EXAM_STATUS_CONFIG['PENDENTE'].className, border: '#f59e0b', text: '#b45309' },
        'Aguardando conferência': { cssClass: EXAM_STATUS_CONFIG['CONFERIDO'].className, border: '#3b82f6', text: '#1e40af' },
        'Aguardando liberação': { cssClass: 'status-aguardando-lib', border: '#8b5cf6', text: '#5b21b6' },
        'Cancelado': { cssClass: EXAM_STATUS_CONFIG['CANCELADO'].className, border: '#ef4444', text: '#b91c1c' }
    };

    const getStatusGeralAtendimento = (exames) => {
        if (!exames || exames.length === 0) return { label: 'Sem exames', cssClass: ATTENDANCE_STATUS_VISUALS['Sem exames'].cssClass };
        
        const allLiberado = exames.every(e => String(e.status).toUpperCase() === 'LIBERADO');
        if (allLiberado) return { label: 'Laudo liberado', cssClass: ATTENDANCE_STATUS_VISUALS['Laudo liberado'].cssClass };
        
        const hasPendente = exames.some(e => String(e.status).toUpperCase() === 'PENDENTE');
        if (hasPendente) return { label: 'Em digitação', cssClass: ATTENDANCE_STATUS_VISUALS['Em digitação'].cssClass };
        
        if (recoletaFeatureEnabled && exames.some(e => e.status === 'AGUARDANDO_RECOLETA') && !exames.some(e => ['DIGITADO', 'CONFERIDO'].includes(e.status))) return { label: 'Aguardando recoleta', cssClass: 'status-pendente' };
        const hasDigitadoWaitingConf = exames.some(e => String(e.status).toUpperCase() === 'DIGITADO' && e.requires_conference === true);
        if (hasDigitadoWaitingConf) return { label: 'Aguardando conferência', cssClass: ATTENDANCE_STATUS_VISUALS['Aguardando conferência'].cssClass };
        
        return { label: 'Aguardando liberação', cssClass: ATTENDANCE_STATUS_VISUALS['Aguardando liberação'].cssClass };
    };

    const renderExamsSummary = (att) => {
        const parts = [];
        if (recoletaFeatureEnabled && att.examesAguardandoRecoleta > 0) parts.push(<span key="rec" style={{ color: '#b45309', fontWeight: 500 }}>{att.examesAguardandoRecoleta} aguardando recoleta</span>);
        if (att.examesLiberados > 0) {
            parts.push(
                <span key="lib" style={{ color: '#059669', fontWeight: 500 }}>
                    {att.examesLiberados} {att.examesLiberados === 1 ? 'liberado' : 'liberados'}
                </span>
            );
        }
        if (att.examesConferidos > 0) {
            parts.push(
                <span key="conf" style={{ color: '#2563eb', fontWeight: 500 }}>
                    {att.examesConferidos} {att.examesConferidos === 1 ? 'conferido' : 'conferidos'}
                </span>
            );
        }
        if (att.examesDigitados > 0) {
            parts.push(
                <span key="dig" style={{ color: '#0284c7', fontWeight: 500 }}>
                    {att.examesDigitados} {att.examesDigitados === 1 ? 'digitado' : 'digitados'}
                </span>
            );
        }
        if (att.examesPendentes > 0) {
            parts.push(
                <span key="pend" style={{ color: '#d97706', fontWeight: 500 }}>
                    {att.examesPendentes} {att.examesPendentes === 1 ? 'pendente' : 'pendentes'}
                </span>
            );
        }
        if (att.examesCancelados > 0) {
            parts.push(
                <span key="canc" style={{ color: '#dc2626', fontWeight: 500 }}>
                    {att.examesCancelados} {att.examesCancelados === 1 ? 'cancelado' : 'cancelados'}
                </span>
            );
        }
        if (att.examesRevisao > 0) {
            parts.push(
                <span key="rev" style={{ color: '#b45309', fontWeight: 500 }}>
                    {att.examesRevisao} {att.examesRevisao === 1 ? 'revisão' : 'revisões'}
                </span>
            );
        }

        return (
            <span>
                Exames: <strong style={{ color: '#334155', fontWeight: 500 }}>{att.examesTotal || 0}</strong> 
                {parts.length > 0 && (
                    <> (
                        {parts.map((part, index) => (
                            <React.Fragment key={index}>
                                {part}
                                {index < parts.length - 1 ? ' / ' : ''}
                            </React.Fragment>
                        ))}
                    )</>
                )}
            </span>
        );
    };

    const statusGeral = getStatusGeralAtendimento(resultados);

    const normalizedOriginSearch = normalizeString(originSearchText);
    const filteredGerais = ATTENDANCE_ORIGINS.filter(o => normalizeString(o.label).includes(normalizedOriginSearch));
    const filteredPostos = POSTOS_UNIDADES_ORDENADOS.filter(o => normalizeString(o.label).includes(normalizedOriginSearch));
    const flatFilteredOrigens = [...filteredGerais, ...filteredPostos];

    const hasAccess = canAccessLaboratorio(currentUserRole, '/laboratorio/resultados');
    if (!hasAccess) {
        return <Navigate to="/laboratorio/dashboard" replace />;
    }

    return (
        <div className="lab-res-container" style={{ paddingTop: '1.25rem', paddingBottom: '1.25rem' }}>
            {/* Header */}
            <header className="lab-res-header">
                <div>
                    <h1 className="lab-title">Resultados</h1>
                    <p className="lab-subtitle">Busca e digitação dos resultados de exames</p>
                </div>
            </header>

            {/* Abas de separação operacional */}
            <div className="lab-res-category-tabs" role="tablist" aria-label="Área de trabalho de resultados">
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeCategory === LAB_EXAM_CATEGORIES.GERAIS}
                    className={`lab-res-category-tab ${activeCategory === LAB_EXAM_CATEGORIES.GERAIS ? 'active' : ''}`}
                    onClick={() => handleCategoryTabClick(LAB_EXAM_CATEGORIES.GERAIS)}
                    disabled={saving}
                >
                    Exames gerais
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA}
                    className={`lab-res-category-tab ${activeCategory === LAB_EXAM_CATEGORIES.CITOLOGIA ? 'active' : ''}`}
                    onClick={() => handleCategoryTabClick(LAB_EXAM_CATEGORIES.CITOLOGIA)}
                    disabled={saving}
                >
                    Citologia
                </button>
            </div>

            {/* Filtros */}
            {!selectedAttendance && (
                <div className={`lab-filters-card ${selectedAttendance ? 'compact' : ''}`}>
                <div className="lab-filters-grid">
                    <div className="lab-filter-group">
                        <label>{recoletaFeatureEnabled ? 'Data da coleta' : 'Data Inicial'}</label>
                        <input type="date" className="lab-input" value={searchFilters.date} onChange={(e) => setSearchFilters({...searchFilters, date: e.target.value})} onKeyDown={handleFilterKeyDown} />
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
                        <input type="text" className="lab-input" placeholder="Nome do paciente..." value={searchFilters.patient} onChange={(e) => setSearchFilters({...searchFilters, patient: e.target.value})} onKeyDown={handleFilterKeyDown} />
                    </div>
                    <div className="lab-filter-group">
                        <label>Cód. Paciente</label>
                        <input type="text" className="lab-input" placeholder="Cód. legado" value={searchFilters.patient_code} onChange={(e) => setSearchFilters({...searchFilters, patient_code: e.target.value})} onKeyDown={handleFilterKeyDown} />
                    </div>
                    <div className="lab-filter-group">
                        <label>Status</label>
                        <select className="lab-select" value={searchFilters.status} onChange={(e) => setSearchFilters({...searchFilters, status: e.target.value})}>
                            <option value="Todos">Todos</option>
                            <option value="Em digitação">Em digitação</option>
                            {recoletaFeatureEnabled && <option value="Aguardando recoleta">Aguardando recoleta (sem filtro de data)</option>}
                            <option value="Aguardando conferência">Aguardando conferência</option>
                            <option value="Conferidos">Conferidos</option>
                            <option value="Liberados">Liberados</option>
                            <option value="Cancelados">Cancelados</option>
                        </select>
                    </div>
                    <div className="lab-filter-group">
                        <label>Origem</label>
                        <select className="lab-select" value={searchFilters.attendance_origin} onChange={(e) => setSearchFilters({...searchFilters, attendance_origin: e.target.value})}>
                            <option value="">Todos</option>
                            {ATTENDANCE_ORIGINS.map(origin => (
                                <option key={origin.value} value={origin.value}>{origin.label}</option>
                            ))}
                        </select>
                    </div>
                    <div className="lab-filter-group lab-filter-actions">
                        <label className="filter-label-spacer" aria-hidden="true">Ação</label>
                        <button className="lab-btn lab-btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={handleSearch} disabled={loading}>
                            {loading && !selectedAttendance ? <Loader2 className="animate-spin" size={16} /> : <Search size={16} />}
                            Buscar
                        </button>
                    </div>
                </div>
            </div>
            )}

            {/* Empty State */}
            {!selectedAttendance && searchResults === null && !loading && (
                <div className="lab-empty-state" style={{ textAlign: 'center', padding: '4rem', background: '#fff', borderRadius: '12px', marginTop: '1.5rem', border: '1px solid #e2e8f0' }}>
                    <Search size={48} color="#cbd5e1" style={{ margin: '0 auto 1rem auto', display: 'block' }} />
                    <h3 style={{ fontSize: '1.2rem', color: '#334155', marginBottom: '0.5rem', fontWeight: '700' }}>Nenhum exame em digitação.</h3>
                    <p style={{ color: '#64748b' }}>Os exames aparecerão aqui após a abertura de um novo atendimento.</p>
                </div>
            )}

            {/* Loading geral */}
            {!selectedAttendance && loading && (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '4rem' }}>
                    <Loader2 className="animate-spin" size={32} color="#3b82f6" />
                </div>
            )}

            {/* Lista de Resultados da Busca */}
            {!selectedAttendance && searchResults !== null && !loading && (
                <div ref={resultsListRef} className="lab-search-results" style={{ marginTop: '1.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                        <h3 style={{ fontSize: '1.1rem', color: '#1e293b', margin: 0, fontWeight: '700' }}>
                            {!hasMore 
                                ? (searchResults.length === 1 
                                    ? '1 atendimento encontrado' 
                                    : `Atendimentos Encontrados (${searchResults.length})`)
                                : 'Atendimentos Encontrados'
                            }
                        </h3>
                        {hasMore && searchResults.length > 0 && (
                            <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: 500, background: '#f1f5f9', padding: '0.25rem 0.65rem', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                                {searchResults.length} carregados
                            </span>
                        )}
                    </div>

                    {loadingSearch ? (
                        <div style={{ display: 'flex', justifyContent: 'center', padding: '3.5rem' }}>
                            <Loader2 className="animate-spin" size={30} color="#3b82f6" />
                        </div>
                    ) : searchResults.length === 0 ? (
                        <div className="lab-empty-state" style={{ textAlign: 'center', padding: '4rem', background: '#fff', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                            <Search size={48} color="#cbd5e1" style={{ margin: '0 auto 1rem auto', display: 'block' }} />
                            <h3 style={{ fontSize: '1.2rem', color: '#334155', marginBottom: '0.5rem', fontWeight: '700' }}>
                                Nenhum exame em digitação.
                            </h3>
                            <p style={{ color: '#64748b' }}>Os exames aparecerão aqui após a abertura de um novo atendimento.</p>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                            {searchResults.map(att => {
                                const visuals = ATTENDANCE_STATUS_VISUALS[att.statusGeral] || ATTENDANCE_STATUS_VISUALS['Sem exames'];
                                const displayProto = formatProtocolDisplay(att.protocol_number);
                                return (
                                <div key={att.id} className="lab-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', padding: '1rem 1.25rem', borderLeft: `3px solid ${visuals.border}` }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                                        <strong title={att.pacienteNome} style={{ fontSize: '1.15rem', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '1 1 220px', minWidth: 0 }}>{att.pacienteNome}</strong>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: '0.82rem', color: '#1d4ed8', background: '#eff6ff', padding: '0.2rem 0.65rem', borderRadius: '20px', fontWeight: '700', border: '1px solid #bfdbfe', whiteSpace: 'nowrap' }}>
                                                Protocolo: {displayProto}
                                            </span>
                                            <span style={{ fontSize: '0.78rem', color: '#64748b', background: '#f8fafc', padding: '0.2rem 0.6rem', borderRadius: '20px', fontWeight: '500', border: '1px solid #e2e8f0', whiteSpace: 'nowrap' }}>
                                                Cód. Paciente: {att.pacienteCodigo || '---'}
                                            </span>
                                            {att.attendance_date && (
                                                <span style={{ fontSize: '0.8rem', color: '#475569', background: '#f1f5f9', padding: '0.2rem 0.6rem', borderRadius: '20px', fontWeight: '600', border: '1px solid #e2e8f0', whiteSpace: 'nowrap' }}>
                                                    {recoletaFeatureEnabled ? 'Atendimento original:' : 'Data:'} {att.attendance_date.split('-').reverse().join('/')}
                                                </span>
                                            )}
                                            <button className="lab-btn lab-btn-primary" onClick={() => handleSelectAttendance(att)} style={{ whiteSpace: 'nowrap' }}>
                                                <Activity size={16} /> Abrir Atendimento
                                            </button>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.1rem', fontSize: '0.82rem', color: '#64748b' }}>
                                        <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><User size={14} /> Idade: <strong style={{ color: '#334155', fontWeight: 500 }}>{att.pacienteIdade}</strong></span>
                                        <span>Sexo: <strong style={{ color: '#334155', fontWeight: 500 }}>{att.pacienteSexo}</strong></span>
                                        <span>Origem: <strong style={{ color: '#334155', fontWeight: 500 }}>{formatAttendanceOrigin(att.attendance_origin) || att.attendance_origin || 'Não informada'}</strong></span>
                                        <span>CNS: <strong style={{ color: '#334155', fontWeight: 500 }}>{att.pacienteCns || '---'}</strong></span>
                                        <span>CPF: <strong style={{ color: '#334155', fontWeight: 500 }}>{formatCpf(att.pacienteCpf)}</strong></span>
                                        {renderExamsSummary(att)}
                                        <span style={{ marginLeft: 'auto', borderLeft: '1px solid #e2e8f0', paddingLeft: '1.5rem' }}>Status: <strong style={{ color: visuals.text }}>{att.statusGeral}</strong></span>
                                    </div>
                                </div>
                                );
                            })}
                        </div>
                    )}

                    {/* Indicador de carregamento adicional */}
                    {loadingMore && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', padding: '1.25rem 0', color: '#64748b', fontSize: '0.875rem' }}>
                            <Loader2 className="animate-spin" size={18} color="#3b82f6" />
                            <span>Carregando mais atendimentos...</span>
                        </div>
                    )}

                    {/* Tratamento de erro ao carregar mais */}
                    {loadMoreError && (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', padding: '1.25rem 0', color: '#dc2626', fontSize: '0.875rem' }}>
                            <span>{loadMoreError}</span>
                            <button
                                type="button"
                                className="lab-btn lab-btn-secondary"
                                onClick={handleLoadMore}
                                style={{ fontSize: '0.8rem', padding: '0.35rem 0.85rem' }}
                            >
                                <RotateCcw size={14} />
                                Tentar novamente
                            </button>
                        </div>
                    )}

                    {/* Mensagem discreta ao esgotar a lista */}
                    {!hasMore && !loadingMore && !loadMoreError && searchResults && searchResults.length > 0 && (
                        <div style={{ textAlign: 'center', padding: '1.25rem 0 0.5rem 0', color: '#94a3b8', fontSize: '0.82rem', fontWeight: 500 }}>
                            Todos os atendimentos foram carregados.
                        </div>
                    )}

                    {/* Sentinela do IntersectionObserver */}
                    {hasMore && !loadMoreError && (
                        <div ref={sentinelRef} style={{ height: '4px', width: '100%', pointerEvents: 'none' }} aria-hidden="true" />
                    )}
                </div>
            )}

            {/* Estado de transição/carregamento do atendimento de destino (sem expor dados do atendimento anterior) */}
            {selectedAttendance && (isTransitioningAttendance || (loading && attendances.length === 0)) && (
                <div style={{ marginTop: '0.25rem' }}>
                    <div className="lab-card lab-patient-summary" style={{ marginBottom: '1rem', padding: '0.5rem 1.25rem', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', boxShadow: '0 1px 2px rgba(0,0,0,0.02)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', paddingBottom: '0.4rem', borderBottom: '1px solid #f1f5f9' }}>
                            <button
                                type="button"
                                onClick={() => {
                                    detailRequestIdRef.current += 1;
                                    navigatingLockRef.current = false;
                                    setNavigatingDirection(null);
                                    setIsTransitioningAttendance(false);
                                    setLoading(false);
                                    setSelectedAttendance(null);
                                    setAttendances([]);
                                }}
                                style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', border: 'none', background: 'transparent', color: '#64748b', fontWeight: 600, fontSize: '0.85rem', cursor: 'pointer', padding: 0 }}
                            >
                                <ChevronLeft size={16} /> Voltar para busca
                            </button>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <span style={{ fontSize: '0.8rem', color: '#2563eb', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                                    <Loader2 size={14} className="animate-spin" />
                                    Carregando protocolo...
                                </span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                                    <button
                                        type="button"
                                        className="lab-btn"
                                        style={{
                                            padding: '0.4rem',
                                            border: navigatingDirection === 'prev' ? '1px solid #93c5fd' : '1px solid #e2e8f0',
                                            background: navigatingDirection === 'prev' ? '#eff6ff' : '#f8fafc',
                                            borderRadius: '6px',
                                            color: navigatingDirection === 'prev' ? '#2563eb' : '#94a3b8',
                                            cursor: 'not-allowed'
                                        }}
                                        disabled
                                        title="Protocolo anterior"
                                    >
                                        {navigatingDirection === 'prev' ? <Loader2 size={16} className="animate-spin" /> : <ChevronLeft size={16} />}
                                    </button>
                                    <button
                                        type="button"
                                        className="lab-btn"
                                        style={{
                                            padding: '0.4rem',
                                            border: navigatingDirection === 'next' ? '1px solid #93c5fd' : '1px solid #e2e8f0',
                                            background: navigatingDirection === 'next' ? '#eff6ff' : '#f8fafc',
                                            borderRadius: '6px',
                                            color: navigatingDirection === 'next' ? '#2563eb' : '#94a3b8',
                                            cursor: 'not-allowed'
                                        }}
                                        disabled
                                        title="Próximo protocolo"
                                    >
                                        {navigatingDirection === 'next' ? <Loader2 size={16} className="animate-spin" /> : <ChevronRight size={16} />}
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.2rem 0' }}>
                            <div className="lab-ps-item">
                                <span className="lab-ps-label">Protocolo:</span>
                                <span
                                    className="lab-ps-val font-semibold"
                                    style={{
                                        padding: '0.12rem 0.45rem',
                                        borderRadius: '5px',
                                        background: '#eff6ff',
                                        color: '#1d4ed8',
                                        border: '1px solid #bfdbfe',
                                        fontWeight: 700
                                    }}
                                >
                                    {formatProtocolDisplay(selectedAttendance.protocol_number)}
                                </span>
                            </div>
                            <span style={{ fontSize: '0.88rem', color: '#64748b' }}>
                                Obtendo dados do atendimento...
                            </span>
                        </div>
                    </div>

                    <div className="lab-card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.65rem', padding: '3.5rem 1.5rem', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px' }}>
                        <Loader2 size={28} className="animate-spin" color="#3b82f6" />
                        <span style={{ fontSize: '0.92rem', color: '#475569', fontWeight: 500 }}>
                            Carregando exames do protocolo <strong>{formatProtocolDisplay(selectedAttendance.protocol_number)}</strong>...
                        </span>
                    </div>
                </div>
            )}

            {/* Tela de Digitação e Resumo (Sempre condicionado a um atendimento selecionado e carregado) */}
            {selectedAttendance && !isTransitioningAttendance && attendances.length > 0 && (
                <div style={{ marginTop: '0.25rem' }}>
                    
                    {/* Resumo do Paciente com Ações Integradas */}
                    <div ref={examTopRef} className="lab-card lab-patient-summary" style={{ marginBottom: '1rem', padding: '0.5rem 1.25rem', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', boxShadow: '0 1px 2px rgba(0,0,0,0.02)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', paddingBottom: '0.4rem', borderBottom: '1px solid #f1f5f9' }}>
                            <button 
                                onClick={handleBackToSearch} 
                                style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', border: 'none', background: 'transparent', color: '#64748b', fontWeight: 600, fontSize: '0.85rem', cursor: 'pointer', padding: '0' }}
                            >
                                <ChevronLeft size={16} /> Voltar para busca
                            </button>
                            
                            <div className="lab-header-actions" style={{ position: 'relative', display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
                                {feedbackMsg && (
                                    <div style={{
                                        position: 'absolute', top: '50%', right: '100%', 
                                        transform: 'translateY(-50%)', marginRight: '1rem',
                                        background: feedbackMsg.type === 'success' ? '#d1fae5' : feedbackMsg.type === 'info' ? '#eff6ff' : '#fee2e2',
                                        color: feedbackMsg.type === 'success' ? '#047857' : feedbackMsg.type === 'info' ? '#1d4ed8' : '#b91c1c',
                                        border: `1px solid ${feedbackMsg.type === 'success' ? '#10b981' : feedbackMsg.type === 'info' ? '#93c5fd' : '#ef4444'}`,
                                        padding: '0.4rem 0.8rem', borderRadius: '6px',
                                        fontWeight: '600', fontSize: '0.85rem', zIndex: 10,
                                        whiteSpace: 'nowrap',
                                        boxShadow: '0 2px 4px rgba(0,0,0,0.05)'
                                    }}>
                                        {feedbackMsg.text}
                                    </div>
                                )}

                                {canWriteLaboratorio(currentUserRole) && (
                                    <button
                                        type="button"
                                        className="lab-btn-manage-exams"
                                        onClick={() => setShowGerenciarExamesModal(true)}
                                        title="Gerenciar exames do atendimento"
                                    >
                                        <Layers size={14} />
                                        <span>Gerenciar exames</span>
                                    </button>
                                )}

                                {selectedAttendance && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', marginLeft: '0.25rem' }}>
                                        <button 
                                            type="button"
                                            className="lab-btn" 
                                            style={{
                                                padding: '0.4rem',
                                                border: navigatingDirection === 'prev' ? '1px solid #93c5fd' : '1px solid #e2e8f0',
                                                background: navigatingDirection === 'prev' ? '#eff6ff' : '#fff',
                                                borderRadius: '6px',
                                                color: navigatingDirection === 'prev' ? '#2563eb' : '#334155',
                                                cursor: (loading || saving || Boolean(navigatingDirection)) ? 'not-allowed' : 'pointer'
                                            }}
                                            onClick={() => handleNavigatePatient('prev')}
                                            disabled={loading || saving || Boolean(navigatingDirection)}
                                            title="Protocolo anterior"
                                        >
                                            {navigatingDirection === 'prev' ? <Loader2 size={16} className="animate-spin" /> : <ChevronLeft size={16} />}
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
                                                cursor: (loading || saving || Boolean(navigatingDirection)) ? 'not-allowed' : 'pointer'
                                            }}
                                            onClick={() => handleNavigatePatient('next')}
                                            disabled={loading || saving || Boolean(navigatingDirection)}
                                            title="Próximo protocolo"
                                        >
                                            {navigatingDirection === 'next' ? <Loader2 size={16} className="animate-spin" /> : <ChevronRight size={16} />}
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.25rem', alignItems: 'center', borderBottom: '1px solid #f1f5f9', paddingBottom: '0.4rem' }}>
                                <div className="lab-ps-item" style={{ borderRight: '1px solid #e2e8f0', paddingRight: '1.25rem' }}>
                                    <span className="lab-ps-label">Protocolo:</span>
                                    {isEditingProtocol ? (
                                        <input
                                            ref={directProtocolRef}
                                            type="text"
                                            className="lab-ps-val font-semibold"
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
                                            onBlur={() => {
                                                setIsEditingProtocol(false);
                                            }}
                                            style={{
                                                width: '115px',
                                                padding: '0.12rem 0.4rem',
                                                border: '1px solid #3b82f6',
                                                borderRadius: '4px',
                                                outline: 'none',
                                                background: '#fff',
                                                color: '#1d4ed8',
                                                fontWeight: 700,
                                                fontFamily: 'inherit',
                                                lineHeight: 'inherit',
                                                margin: 0
                                            }}
                                        />
                                    ) : (
                                        <span
                                            className="lab-ps-val font-semibold"
                                            style={{
                                                cursor: 'pointer',
                                                padding: '0.12rem 0.45rem',
                                                borderRadius: '5px',
                                                background: '#eff6ff',
                                                color: '#1d4ed8',
                                                border: '1px solid #bfdbfe',
                                                fontWeight: 700,
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '0.3rem'
                                            }}
                                            onClick={() => {
                                                const currentFormatted = formatProtocolDisplay(currentAttendance.protocol_number, '');
                                                setDirectProtocolValue(currentFormatted);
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
                                            {formatProtocolDisplay(currentAttendance.protocol_number)}
                                            <Pencil size={12} style={{ opacity: 0.75 }} />
                                        </span>
                                    )}
                                </div>

                                <div className="lab-ps-item" style={{ flex: 1, minWidth: '200px' }}>
                                    <span className="lab-ps-label">Paciente:</span>{' '}
                                    <span className="lab-ps-val text-primary" style={{ fontSize: '1.15rem', fontWeight: '600' }}>
                                        {currentAttendance.pacienteNome}
                                    </span>
                                </div>

                                <div className="lab-ps-item" style={{ fontSize: '0.82rem', color: '#64748b' }}>
                                    <span className="lab-ps-label" style={{ fontWeight: 500 }}>Cód. Paciente:</span>
                                    {isEditingPatientCode ? (
                                        <input
                                            ref={directPatientCodeRef}
                                            type="text"
                                            className="lab-ps-val"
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
                                            onBlur={() => {
                                                setIsEditingPatientCode(false);
                                            }}
                                            style={{
                                                width: '78px',
                                                padding: '0.1rem 0.35rem',
                                                border: '1px solid #cbd5e1',
                                                borderRadius: '4px',
                                                outline: 'none',
                                                background: '#fff',
                                                color: '#334155',
                                                fontFamily: 'inherit',
                                                lineHeight: 'inherit',
                                                margin: 0
                                            }}
                                        />
                                    ) : (
                                        <span 
                                            className="lab-ps-val" 
                                            style={{ cursor: 'pointer', padding: '0.1rem 0.35rem', borderRadius: '4px', color: '#475569', fontWeight: 500 }}
                                            onClick={() => {
                                                setDirectPatientCodeValue(currentAttendance.pacienteCodigo || '');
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
                                            onMouseEnter={(e) => { e.currentTarget.style.background = '#f1f5f9'; }}
                                            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                        >
                                            {currentAttendance.pacienteCodigo || '---'}
                                        </span>
                                    )}
                                </div>
                            </div>
                            
                            <div style={{ display: 'flex', flexWrap: 'nowrap', gap: '1rem', alignItems: 'center', fontSize: '0.85rem', width: '100%', overflow: 'visible' }}>
                                <div className="lab-ps-item" style={{ whiteSpace: 'nowrap' }}><span className="lab-ps-label">Idade:</span> <span className="lab-ps-val">{currentAttendance.pacienteIdade}</span></div>
                                <div className="lab-ps-item" style={{ whiteSpace: 'nowrap' }}><span className="lab-ps-label">Sexo:</span> <span className="lab-ps-val">{currentAttendance.pacienteSexo}</span></div>
                                <div className="lab-ps-item" style={{ whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                    <span className="lab-ps-label">Origem:</span> 
                                    {isEditingOrigin ? (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', position: 'relative' }}>
                                            <div 
                                                ref={originRef}
                                                style={{ 
                                                    position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                                    cursor: updatingOrigin ? 'not-allowed' : 'text', border: '1px solid #cbd5e1',
                                                    outline: 'none', minHeight: '32px', padding: 0, borderRadius: '4px', background: '#fff', width: '220px'
                                                }}
                                            >
                                                <input 
                                                    type="text"
                                                    autoFocus
                                                    placeholder="Selecione ou digite..."
                                                    disabled={updatingOrigin}
                                                    value={isOriginDropdownOpen ? originSearchText : (TODAS_ORIGENS.find(o => o.value === newOriginValue)?.label || '')}
                                                    onChange={(e) => {
                                                        setOriginSearchText(e.target.value);
                                                        if (!isOriginDropdownOpen) setIsOriginDropdownOpen(true);
                                                        setOriginHighlightedIndex(0);
                                                    }}
                                                    onFocus={(e) => {
                                                        if (updatingOrigin) return;
                                                        setIsOriginDropdownOpen(true);
                                                        setOriginSearchText(TODAS_ORIGENS.find(o => o.value === newOriginValue)?.label || '');
                                                        setOriginHighlightedIndex(0);
                                                        setTimeout(() => e.target.select(), 10);
                                                    }}
                                                    onBlur={() => {
                                                        setTimeout(() => setIsOriginDropdownOpen(false), 200);
                                                    }}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'ArrowDown') {
                                                            e.preventDefault();
                                                            if (!isOriginDropdownOpen) {
                                                                setIsOriginDropdownOpen(true);
                                                                setOriginHighlightedIndex(0);
                                                            } else {
                                                                setOriginHighlightedIndex(prev => (prev < flatFilteredOrigens.length - 1 ? prev + 1 : prev));
                                                            }
                                                        } else if (e.key === 'ArrowUp') {
                                                            e.preventDefault();
                                                            setOriginHighlightedIndex(prev => (prev > 0 ? prev - 1 : 0));
                                                        } else if (e.key === 'Enter') {
                                                            if (isOriginDropdownOpen) {
                                                                e.preventDefault();
                                                                if (flatFilteredOrigens.length > 0) {
                                                                    const idx = originHighlightedIndex >= 0 && originHighlightedIndex < flatFilteredOrigens.length ? originHighlightedIndex : 0;
                                                                    const selected = flatFilteredOrigens[idx];
                                                                    setNewOriginValue(selected.value);
                                                                    setIsOriginDropdownOpen(false);
                                                                }
                                                            }
                                                        } else if (e.key === 'Escape') {
                                                            if (isOriginDropdownOpen) {
                                                                e.preventDefault();
                                                                setIsOriginDropdownOpen(false);
                                                            } else {
                                                                setIsEditingOrigin(false);
                                                                setNewOriginValue('');
                                                            }
                                                        }
                                                    }}
                                                    style={{ width: '100%', border: 'none', background: 'transparent', outline: 'none', color: '#0f172a', padding: '0.2rem 0.5rem', fontSize: '0.85rem' }}
                                                />
                                                <ChevronDown size={14} color="#64748b" style={{ transform: isOriginDropdownOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 200ms ease', marginRight: '0.4rem', flexShrink: 0 }} onMouseDown={(e) => e.preventDefault()} onClick={() => {
                                                    if (!updatingOrigin) {
                                                        if (isOriginDropdownOpen) setIsOriginDropdownOpen(false);
                                                        else {
                                                            const input = originRef.current?.querySelector('input');
                                                            if (input) input.focus();
                                                        }
                                                    }
                                                }}/>
                                                
                                                {isOriginDropdownOpen && !updatingOrigin && (
                                                    <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, width: '250px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '6px', boxShadow: '0 4px 10px rgba(0, 0, 0, 0.1)', zIndex: 9999, overflowY: 'auto', maxHeight: '250px', animation: 'slideDownDropdown 200ms ease-out forwards', transformOrigin: 'top center' }}>
                                                        {flatFilteredOrigens.length === 0 ? (
                                                            <div style={{ padding: '0.5rem', color: '#64748b', fontSize: '0.85rem', textAlign: 'center' }}>Nenhuma origem encontrada.</div>
                                                        ) : (
                                                            <>
                                                                {filteredGerais.length > 0 && (
                                                                    <div style={{ padding: '0.4rem 0.6rem', fontSize: '0.7rem', fontWeight: 700, color: '#94a3b8', background: '#f8fafc', borderBottom: '1px solid #f1f5f9' }}>
                                                                        ORIGENS GERAIS
                                                                    </div>
                                                                )}
                                                                {filteredGerais.map((origin) => {
                                                                    const idx = flatFilteredOrigens.findIndex(o => o.value === origin.value);
                                                                    return (
                                                                        <div 
                                                                            key={origin.value}
                                                                            onMouseDown={(e) => e.preventDefault()}
                                                                            onClick={(e) => { e.stopPropagation(); setNewOriginValue(origin.value); setIsOriginDropdownOpen(false); }}
                                                                            style={{ padding: '0.4rem 0.6rem', cursor: 'pointer', background: originHighlightedIndex === idx || (originHighlightedIndex === -1 && newOriginValue === origin.value) ? '#eff6ff' : 'transparent', color: newOriginValue === origin.value ? '#1d4ed8' : '#334155', fontWeight: newOriginValue === origin.value ? '600' : '500', fontSize: '0.85rem', transition: 'background 150ms' }}
                                                                            onMouseEnter={() => setOriginHighlightedIndex(idx)}
                                                                        >
                                                                            {origin.label}
                                                                        </div>
                                                                    );
                                                                })}
                                                                {filteredPostos.length > 0 && (
                                                                    <div style={{ padding: '0.4rem 0.6rem', fontSize: '0.7rem', fontWeight: 700, color: '#94a3b8', background: '#f8fafc', borderBottom: '1px solid #f1f5f9', borderTop: filteredGerais.length > 0 ? '1px solid #e2e8f0' : 'none' }}>
                                                                        POSTOS / UNIDADES
                                                                    </div>
                                                                )}
                                                                {filteredPostos.map((origin) => {
                                                                    const idx = flatFilteredOrigens.findIndex(o => o.value === origin.value);
                                                                    return (
                                                                        <div 
                                                                            key={origin.value}
                                                                            onMouseDown={(e) => e.preventDefault()}
                                                                            onClick={(e) => { e.stopPropagation(); setNewOriginValue(origin.value); setIsOriginDropdownOpen(false); }}
                                                                            style={{ padding: '0.4rem 0.6rem', cursor: 'pointer', background: originHighlightedIndex === idx || (originHighlightedIndex === -1 && newOriginValue === origin.value) ? '#eff6ff' : 'transparent', color: newOriginValue === origin.value ? '#1d4ed8' : '#334155', fontWeight: newOriginValue === origin.value ? '600' : '500', fontSize: '0.85rem', transition: 'background 150ms' }}
                                                                            onMouseEnter={() => setOriginHighlightedIndex(idx)}
                                                                        >
                                                                            {origin.label}
                                                                        </div>
                                                                    );
                                                                })}
                                                            </>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                            <button 
                                                type="button"
                                                className="lab-btn lab-btn-primary" 
                                                style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem', borderRadius: '4px' }}
                                                onClick={() => handleUpdateOrigin(newOriginValue)}
                                                disabled={updatingOrigin || !newOriginValue}
                                            >
                                                {updatingOrigin ? <Loader2 size={12} className="animate-spin" /> : 'Salvar'}
                                            </button>
                                            <button 
                                                type="button"
                                                className="lab-btn lab-btn-secondary" 
                                                style={{ padding: '0.2rem 0.5rem', fontSize: '0.75rem', borderRadius: '4px' }}
                                                onClick={() => { setIsEditingOrigin(false); setNewOriginValue(''); setIsOriginDropdownOpen(false); setOriginSearchText(''); }}
                                                disabled={updatingOrigin}
                                            >
                                                Cancelar
                                            </button>
                                        </div>
                                    ) : (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                            <span className="lab-ps-val">
                                                {formatAttendanceOrigin(currentAttendance.attendance_origin) || currentAttendance.attendance_origin || 'Não informada'}
                                            </span>
                                            {canWriteLaboratorio(currentUserRole) && (
                                                <button
                                                    type="button"
                                                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: '#64748b', display: 'flex', alignItems: 'center', padding: '2px', borderRadius: '4px' }}
                                                    onClick={() => {
                                                        setNewOriginValue(currentAttendance.attendance_origin || '');
                                                        setIsEditingOrigin(true);
                                                    }}
                                                    title="Editar origem"
                                                >
                                                    <Pencil size={14} />
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                                <div className="lab-ps-item" style={{ whiteSpace: 'nowrap' }}><span className="lab-ps-label">Data:</span> <span className="lab-ps-val">{currentAttendance.attendance_date ? currentAttendance.attendance_date.split('-').reverse().join('/') : 'Não informada'}</span></div>
                                <div className="lab-ps-item" style={{ whiteSpace: 'nowrap' }}><span className="lab-ps-label">Exames:</span> <span className="lab-ps-val">{resultados.length}</span></div>
                                <div className="lab-ps-item" style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}><span className="lab-ps-label">Médico:</span> <span className="lab-ps-val">{currentAttendance.requesting_doctor || 'Não informado'}</span></div>
                                <div className="lab-ps-item" style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>
                                    <span className={`lab-status-tag ${statusGeral.cssClass}`}>{statusGeral.label}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Layout Principal */}
                    <div className="lab-res-layout">
                
                {/* Coluna Esquerda: Exames & Ações Finais */}
                <div className="lab-res-sidebar">
                    <div className="lab-card lab-exams-list-card">
                        <div className="lab-card-header">
                            <h3 className="lab-card-title"><Activity size={18} /> Exames do Atendimento</h3>
                        </div>
                        <div className="lab-exams-list" style={{ maxHeight: 'calc(100vh - 140px)', overflowY: 'auto', overflowX: 'hidden', paddingRight: '4px' }}>
                            {resultados.map((res) => (
                                <div 
                                    key={res.id} 
                                    id={`exam-item-${res.id}`}
                                    className={`lab-exam-item ${selectedExamId === res.id ? 'active' : ''}`}
                                    onClick={() => handleSelectExamWithCheck(res)}
                                >
                                    <div className="lab-exam-item-header">
                                        <span className="lab-exam-code">{res.exameCodigo}</span>
                                        <span className={`lab-status-tag ${EXAM_STATUS_CONFIG[String(res.status || 'PENDENTE').toUpperCase()]?.className || 'status-pendente'}`}>
                                            {EXAM_STATUS_CONFIG[String(res.status || 'PENDENTE').toUpperCase()]?.label || res.status || 'PENDENTE'}
                                        </span>
                                    </div>
                                    <div className="lab-exam-name">{res.exameNome}</div>
                                    {recoletaFeatureEnabled && res.collection_version > 0 && <small>Recoleta {res.collection_version} · {res.collection_date ? res.collection_date.split('-').reverse().join('/') : 'Sem nova coleta'}</small>}
                                </div>
                            ))}
                        </div>
                    </div>

                    </div>

                {/* Coluna Direita: Digitação e Histórico */}
                <div className="lab-res-main">
                    {/* Painel de Digitação */}
                    {selectedResult.id && (
                        <div className={`lab-card lab-typing-card ${isCompactExam ? 'resultados-exame--compacto' : ''} ${isUri ? 'resultados-exame--uri' : ''} ${isCitologia ? 'resultados-exame--citologia' : ''}`} style={{ maxHeight: 'calc(100vh - 120px)', overflowY: 'auto' }}>
                            <div className="lab-typing-header">
                                <div className="lab-typing-title">
                                    <h2>{selectedResult.exameCodigo} — {selectedResult.exameNome}</h2>
                                    {recoletaFeatureEnabled && selectedResult.collection_version > 0 && <small>Recoleta {selectedResult.collection_version} · {selectedResult.collection_date ? selectedResult.collection_date.split('-').reverse().join('/') : 'Sem data de nova coleta'}</small>}
                                    <div className="lab-typing-badges">
                                        <span className="lab-badge lab-badge-gray">Parâmetros: {selectedResult.structuredValues?.length || 0}</span>
                                    </div>
                                </div>
                                <div className="lab-typing-header-right">
                                    {selectedResult.availableAnalyzers && selectedResult.availableAnalyzers.length > 1 && (
                                        <div className="lab-analyzer-selector-group">
                                            <label htmlFor="lab-exam-analyzer-select" className="lab-analyzer-selector-label">
                                                Equipamento:
                                            </label>
                                            <select
                                                id="lab-exam-analyzer-select"
                                                className="lab-analyzer-select"
                                                value={selectedAnalyzer || ''}
                                                disabled={isReadOnly || saving}
                                                onChange={(e) => handleAnalyzerChange(e.target.value)}
                                            >
                                                {selectedResult.availableAnalyzers.map((analyzer) => (
                                                    <option key={analyzer} value={analyzer}>
                                                        {analyzer}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}
                                    {canSolicitarRecoleta && (
                                        <button
                                            type="button"
                                            className="lab-btn lab-btn-outline"
                                            onClick={handleOpenRecoletaModal}
                                            disabled={saving || reopeningResult}
                                            style={{
                                                padding: '0.32rem 0.65rem',
                                                fontSize: '0.78rem',
                                                color: '#475569',
                                                borderColor: '#cbd5e1',
                                                background: '#ffffff',
                                                gap: '0.35rem',
                                                whiteSpace: 'nowrap'
                                            }}
                                            title="Solicitar nova coleta para este exame"
                                        >
                                            <RotateCcw size={13} />
                                            Solicitar recoleta
                                        </button>
                                    )}
                                    <div className="lab-typing-status">
                                        <span className={`lab-status-tag ${EXAM_STATUS_CONFIG[String(selectedResult.status || 'PENDENTE').toUpperCase()]?.className || 'status-pendente'}`}>
                                            {EXAM_STATUS_CONFIG[String(selectedResult.status || 'PENDENTE').toUpperCase()]?.label || selectedResult.status || 'PENDENTE'}
                                        </span>
                                    </div>
                                </div>
                            </div>

                            <div className="lab-typing-body">

                                {isReadOnly && (
                                    <div style={{
                                        background: '#eff6ff',
                                        border: '1px solid #bfdbfe',
                                        borderRadius: '8px',
                                        padding: '0.75rem',
                                        marginBottom: '1rem',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: '0.75rem',
                                        flexWrap: 'wrap',
                                        color: '#1e40af',
                                        fontSize: '0.9rem',
                                        fontWeight: 500
                                    }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, flex: 1 }}>
                                            <Info size={18} style={{ flexShrink: 0 }} />
                                            <span>{getReadOnlyMessage(normalizedStatus)}</span>
                                        </div>

                                        {normalizedStatus === 'LIBERADO' && canReopenReleasedResult && (
                                            <button
                                                type="button"
                                                className="lab-btn lab-btn-outline"
                                                onClick={handleOpenReopenModal}
                                                disabled={reopeningResult || saving}
                                                style={{ whiteSpace: 'nowrap', background: '#fff' }}
                                                title="Reabrir este exame para correção e nova conferência"
                                            >
                                                {reopeningResult ? <Loader2 className="animate-spin" size={16} /> : <RotateCcw size={16} />}
                                                Corrigir resultado
                                            </button>
                                        )}
                                    </div>
                                )}
                                
                                {!isReadOnly && isDigitado && (
                                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0.75rem', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#475569', fontSize: '0.9rem', fontWeight: 500 }}>
                                        <Info size={18} />
                                        <span>Este exame já foi digitado e está aguardando conferência. Os resultados ainda podem ser corrigidos.</span>
                                    </div>
                                )}

                                {(() => {
                                    let patientAgeDays = -1;
                                    if (currentAttendance?.pacienteNascimento) {
                                        const bDate = new Date(currentAttendance.pacienteNascimento);
                                        const aDate = new Date();
                                        if (!isNaN(bDate)) {
                                            patientAgeDays = Math.floor((aDate - bDate) / (1000 * 60 * 60 * 24));
                                        }
                                    }
                                    let pSex = String(currentAttendance?.pacienteSexo || '').toUpperCase();
                                    let patientSexGroup = pSex.startsWith('M') ? 'MALE' : pSex.startsWith('F') ? 'FEMALE' : 'UNKNOWN';
                                    const isHemo = String(selectedResult?.exameCodigo || '').toUpperCase() === 'HEMO';
                                    const isBil = String(selectedResult?.exameCodigo || '').toUpperCase() === 'BIL';
                                    const isUri = isUriExam(selectedResult?.exameCodigo);
                                    const isCitologiaRender = isCitologiaExam(selectedResult?.exameCodigo);
                                    const obsCodes = new Set(['OBSERVACOES_ERITROGRAMA', 'OBS_ERITROGRAMA', 'SERIE_ERITROCITARIA', 'S_ERITROCITARIA', 'SERIE_LEUCOCITARIA', 'S_LEUCOCITARIA', 'SERIE_PLAQUETARIA', 'S_PLAQUETARIA']);

                                    if (isCitologiaRender) {
                                        const orderedCitParams = sortCitologiaParameters(selectedResult.structuredValues || []);
                                        const shortCitParams = orderedCitParams.filter(p => isCitologiaShortParam(getCitologiaParamCode(p)));
                                        const multilineCitParams = orderedCitParams.filter(p => isCitologiaMultilineParam(getCitologiaParamCode(p)) || !isCitologiaShortParam(getCitologiaParamCode(p)));

                                        return (
                                            <div className="resultados-citologia-wrapper">
                                                {shortCitParams.length > 0 && (
                                                    <div className="resultados-citologia-section">
                                                        <div className="lab-section-header resultados-citologia-section-header">
                                                            IDENTIFICAÇÃO E AMOSTRA
                                                        </div>
                                                        <div className="resultados-citologia-short-grid">
                                                            {shortCitParams.map((param, idx) => {
                                                                const formState = formValues[param.id] || {};
                                                                const isMissing = missingFields.includes(param.id);
                                                                const paramCode = getCitologiaParamCode(param);

                                                                return (
                                                                    <div key={param.id} className="resultados-citologia-field">
                                                                        <label className={`resultados-citologia-label${isMissing ? ' is-missing' : ''}`}>
                                                                            {param.name || param.parameter_name || 'Parâmetro'}
                                                                        </label>
                                                                        <input
                                                                            ref={(el) => inputRefs.current[idx] = el}
                                                                            type="text"
                                                                            className={`lab-input-field resultados-citologia-input${isMissing ? ' is-missing' : ''}`}
                                                                            placeholder={paramCode === 'PROTOCOLO_CITOLOGIA' ? 'Informe o protocolo interno...' : 'Digite...'}
                                                                            value={formState.value_text || ''}
                                                                            onChange={(e) => handleValueChange(param.id, 'value_text', e.target.value)}
                                                                            onKeyDown={(e) => handleResultKeyDown(e, idx)}
                                                                            disabled={isReadOnly || saving}
                                                                        />
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    </div>
                                                )}

                                                {multilineCitParams.length > 0 && (
                                                    <div className="resultados-citologia-section">
                                                        <div className="lab-section-header resultados-citologia-section-header">
                                                            DESCRIÇÃO CITOPATOLÓGICA
                                                        </div>
                                                        <div className="resultados-citologia-descriptive-list">
                                                            {multilineCitParams.map((param, idx) => {
                                                                const refIndex = shortCitParams.length + idx;
                                                                const formState = formValues[param.id] || {};
                                                                const isMissing = missingFields.includes(param.id);
                                                                const paramCode = getCitologiaParamCode(param);
                                                                const initialRows = paramCode === 'INTERPRETACAO_RESULTADO' ? 3 : 2;

                                                                return (
                                                                    <div key={param.id} className="resultados-citologia-field">
                                                                        <label className={`resultados-citologia-label${isMissing ? ' is-missing' : ''}`}>
                                                                            {param.name || param.parameter_name || 'Parâmetro'}
                                                                        </label>
                                                                        <textarea
                                                                            ref={(el) => inputRefs.current[refIndex] = el}
                                                                            rows={initialRows}
                                                                            className={`lab-input-field resultados-citologia-textarea${initialRows === 3 ? ' is-interpretation' : ''}${isMissing ? ' is-missing' : ''}`}
                                                                            placeholder="Digite a descrição..."
                                                                            value={formState.value_text || ''}
                                                                            onChange={(e) => handleValueChange(param.id, 'value_text', e.target.value)}
                                                                            disabled={isReadOnly || saving}
                                                                        />
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    }

                                    return (selectedResult.structuredValues || []).map((param, index) => {
                                        const formState = formValues[param.id] || {};
                                        const isNumeric = param.result_type === 'NUMERICO';
                                        const isMissing = missingFields.includes(param.id);
                                        const code = String(param.parameter_code || param.code || '').toUpperCase();
                                        
                                        let refObj = null;
                                        let isCompactRef = false;
                                        let compactRefText = '';
                                        let isObservation = false;
                                        let isCalculatedIndex = false;
                                        const examCodeUpper = String(selectedResult?.exameCodigo || '').trim().toUpperCase();
                                        const isPCRExam = examCodeUpper === 'PCR';
                                        const isSpecialNumericExam = examCodeUpper === 'ASO' || examCodeUpper === 'LATEX';

                                        if (isHemo) {
                                            if (obsCodes.has(code) || param.result_type === 'TEXTO') {
                                                isObservation = true;
                                            } else if (param.reference_text) {
                                                refObj = resolveHemoReference(code, param.reference_text, patientAgeDays, patientSexGroup);
                                                
                                                if (refObj && refObj.valid) {
                                                    isCompactRef = true;
                                                    compactRefText = refObj.text;

                                                    if (refObj.displayLines) {
                                                        const maleLine = refObj.displayLines.find(l => l.isMale);
                                                        const femaleLine = refObj.displayLines.find(l => l.isFemale);
                                                        
                                                        if (maleLine && femaleLine && maleLine.text === femaleLine.text) {
                                                            // As referências são idênticas, não adicionar prefixo
                                                            compactRefText = refObj.text;
                                                        } else {
                                                            const highlightedLine = refObj.displayLines.find(l => l.highlight);
                                                            if (highlightedLine) {
                                                                if (highlightedLine.isMale) compactRefText = `Homens: ${refObj.text}`;
                                                                else if (highlightedLine.isFemale) compactRefText = `Mulheres: ${refObj.text}`;
                                                            } else if (refObj.displayLines.some(l => l.isRel || l.isAbs)) {
                                                                compactRefText = refObj.displayLines.map(l => l.text).join(' | ');
                                                            }
                                                        }
                                                    }
                                                } else if (code === 'MIELOCITOS' || code === 'PLASMOCITOS' || code === 'METAMIELOCITOS') {
                                                    const lines = param.reference_text.split(/\r?\n/).map(l => l.trim()).filter(l => l);
                                                    if (lines.length > 0) {
                                                        isCompactRef = true;
                                                        compactRefText = lines.join(' | ');
                                                    }
                                                }
                                            }
                                        }
                                        if (isCalculatedParameter(selectedResult?.exameCodigo, code)) {
                                            isCalculatedIndex = true;
                                        }

                                        let sectionHeader = null;
                                        if (isHemo) {
                                            if (code === 'HEMACIAS') sectionHeader = 'ERITROGRAMA';
                                            else if (code === 'LEUCOCITOS') sectionHeader = 'LEUCOGRAMA';
                                            else if (code === 'PLAQUETAS') sectionHeader = 'SÉRIE PLAQUETÁRIA';
                                            else if (code === 'SERIE_ERITROCITARIA' || code === 'S_ERITROCITARIA') sectionHeader = 'OBSERVAÇÕES MORFOLÓGICAS';
                                        } else if (isUri) {
                                            sectionHeader = getUriSectionHeader(param);
                                        }

                                        const renderContainerPadding = isCompactRef || isObservation ? '0.25rem' : '0.75rem';

                                        // Indicador em tempo real do total do Leucograma
                                        let leucoIndicator = null;
                                        if (isHemo && code === 'LEUCOCITOS') {
                                            const leucoTotal = calculateLeucogramaTotal(formValues);

                                            let leucoColor = '#64748b';
                                            let leucoIcon = '';
                                            let leucoMsg = '';
                                            if (leucoTotal === 100) {
                                                leucoColor = '#16a34a';
                                                leucoIcon = '✓';
                                                leucoMsg = `Soma do leucograma: ${leucoTotal}% (Esperado: 100%) ${leucoIcon}`;
                                            } else if (leucoTotal < 100) {
                                                leucoColor = '#d97706';
                                                leucoMsg = `Soma do leucograma: ${leucoTotal}% (Esperado: 100%) — Faltam ${100 - leucoTotal}%.`;
                                            } else {
                                                leucoColor = '#dc2626';
                                                leucoMsg = `Soma do leucograma: ${leucoTotal}% (Esperado: 100%) — Excede ${leucoTotal - 100}%.`;
                                            }

                                            leucoIndicator = (
                                                <div style={{
                                                    marginTop: '4px',
                                                    marginBottom: '8px',
                                                    padding: '6px 12px',
                                                    borderRadius: '6px',
                                                    backgroundColor: leucoTotal === 100 ? '#f0fdf4' : '#fffbeb',
                                                    border: `1px solid ${leucoTotal === 100 ? '#bbf7d0' : '#fde68a'}`,
                                                    fontSize: '0.85rem',
                                                    fontWeight: 600,
                                                    color: leucoColor,
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '6px'
                                                }}>
                                                    <span>{leucoMsg}</span>
                                                </div>
                                            );
                                        }

                                        return (
                                            <React.Fragment key={param.id}>
                                                {sectionHeader && (
                                                    <div 
                                                        className={isUri ? "lab-uri-section-header" : "lab-section-header"} 
                                                        style={!isUri ? { marginTop: '1.25rem', marginBottom: '0.5rem', paddingBottom: '0.25rem', borderBottom: '2px solid #e2e8f0', color: '#64748b', fontSize: '0.85rem', fontWeight: 600, textTransform: 'uppercase' } : undefined}
                                                    >
                                                        {isUri ? (
                                                            <div className="lab-uri-section-grid">
                                                                <span className="lab-uri-section-title">{sectionHeader}</span>
                                                                <span className="lab-uri-column-title">RESULTADO</span>
                                                                <span className="lab-uri-column-title">VALOR DE REFERÊNCIA</span>
                                                            </div>
                                                        ) : (
                                                            sectionHeader
                                                        )}
                                                    </div>
                                                )}
                                                {leucoIndicator}
                                                <div className="lab-typing-parameter-block" style={{ marginBottom: renderContainerPadding, paddingBottom: renderContainerPadding, borderBottom: '1px solid #f1f5f9' }}>
                                                    <div className="lab-typing-result-row" style={{ alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', display: 'flex' }}>
                                                        <div className="lab-typing-input-group" style={{ flex: isCompactRef ? '0 0 58%' : 1, minWidth: isCompactRef ? '300px' : '300px', display: 'flex', alignItems: isPCRExam ? 'flex-start' : 'center', gap: '0.75rem' }}>
                                                            {(() => {
                                                                const displayName = isUri ? getUriParameterDisplayName(param) : (param.name || 'Parâmetro');
                                                                return (
                                                                    <label style={{ color: isMissing ? '#ef4444' : undefined, flex: isCompactRef ? '0 0 35%' : (examCodeUpper === 'GSRH' ? '0 0 170px' : 'none'), minWidth: isCompactRef ? '120px' : undefined, margin: 0, fontSize: isCompactRef ? '0.9rem' : undefined, whiteSpace: examCodeUpper === 'GSRH' ? 'normal' : 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: isPCRExam ? 'none' : undefined, lineHeight: examCodeUpper === 'GSRH' ? '1.2' : undefined }} title={displayName}>
                                                                        {displayName}
                                                                    </label>
                                                                );
                                                            })()}
                                                            <div className="lab-input-wrapper" style={{ display: 'flex', alignItems: 'stretch', flex: 1 }}>
                                                                {isPCRExam ? (() => {
                                                                    let pcrDil = '';
                                                                    let pcrRes = '';
                                                                    const rawPcr = formState.value_text || (formState.value_numeric != null ? String(formState.value_numeric) : '');
                                                                    const cleanPcr = rawPcr.replace('mg/L', '').trim();
                                                                    if (cleanPcr.includes('—')) {
                                                                        const parts = cleanPcr.split('—').map(p => p.trim());
                                                                        pcrDil = parts[0];
                                                                        pcrRes = parts[1] || '';
                                                                    } else {
                                                                        pcrRes = cleanPcr;
                                                                    }
                                                                    
                                                                    return (
                                                                        <div className="pcr-fields" style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', width: '100%', alignItems: 'flex-start' }}>
                                                                            <div className="pcr-field pcr-dilution-field" style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 150px', minWidth: '150px', maxWidth: '180px' }}>
                                                                                <label style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', margin: 0 }}>DILUIÇÃO (OPCIONAL)</label>
                                                                                <input 
                                                                                    type="text" 
                                                                                    placeholder="Ex.: 1/8" 
                                                                                    className="lab-input-field" 
                                                                                    style={{ width: '100%', padding: '0.5rem 0.75rem', border: isMissing ? '2px solid #ef4444' : '1px solid #cbd5e1', borderRadius: '8px', fontSize: '1.1rem', outline: 'none' }}
                                                                                    value={pcrDil}
                                                                                    disabled={isReadOnly || saving}
                                                                                    onChange={(e) => {
                                                                                        const newDil = e.target.value;
                                                                                        const newFull = newDil ? `${newDil} — ${pcrRes} mg/L` : (pcrRes ? `${pcrRes} mg/L` : '');
                                                                                        handleValueChange(param.id, 'value_text', newFull);
                                                                                    }}
                                                                                />
                                                                            </div>
                                                                            <div className="pcr-field pcr-result-field" style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 240px', minWidth: '240px' }}>
                                                                                <label style={{ fontSize: '0.75rem', fontWeight: 600, color: isMissing ? '#ef4444' : '#64748b', margin: 0 }}>RESULTADO *</label>
                                                                                <div className="pcr-result-input-group" style={{ display: 'flex', alignItems: 'stretch' }}>
                                                                                    <input 
                                                                                        type="text" 
                                                                                        placeholder="Ex.: < 6 ou 48" 
                                                                                        disabled={isReadOnly || saving}
                                                                                        className="lab-input-field" 
                                                                                        style={{ flex: 1, padding: '0.5rem 0.75rem', border: isMissing ? '2px solid #ef4444' : '1px solid #cbd5e1', borderRadius: '8px 0 0 8px', fontSize: '1.1rem', outline: 'none', minWidth: 0 }}
                                                                                        value={pcrRes}
                                                                                        onChange={(e) => {
                                                                                            const newRes = e.target.value;
                                                                                            const newFull = pcrDil ? `${pcrDil} — ${newRes} mg/L` : (newRes ? `${newRes} mg/L` : '');
                                                                                            handleValueChange(param.id, 'value_text', newFull);
                                                                                        }}
                                                                                        onKeyDown={(e) => handleResultKeyDown(e, index)}
                                                                                        ref={(el) => inputRefs.current[index] = el}
                                                                                    />
                                                                                    <div className="pcr-unit" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 0.75rem', background: '#f8fafc', border: isMissing ? '2px solid #ef4444' : '1px solid #cbd5e1', borderLeft: 'none', borderRadius: '0 8px 8px 0', color: '#475569', fontWeight: 600, whiteSpace: 'nowrap', fontSize: '0.9rem' }}>
                                                                                        mg/L
                                                                                    </div>
                                                                                </div>
                                                                            </div>
                                                                        </div>
                                                                    );
                                                                })() : isObservation && !isNumeric ? (
                                                                    <textarea
                                                                        ref={(el) => inputRefs.current[index] = el}
                                                                        className="lab-input-field"
                                                                        style={{
                                                                            flex: 1,
                                                                            padding: '0.5rem 0.75rem',
                                                                            border: isMissing ? '2px solid #ef4444' : '1px solid #cbd5e1',
                                                                            borderRadius: '8px',
                                                                            fontSize: '1rem',
                                                                            outline: 'none',
                                                                            backgroundColor: isMissing ? '#fef2f2' : undefined,
                                                                            minHeight: '60px',
                                                                            resize: 'vertical'
                                                                        }}
                                                                        placeholder="Observações..."
                                                                        value={formState.value_text || ''}
                                                                        onChange={(e) => handleValueChange(param.id, 'value_text', e.target.value)}
                                                                        onBlur={() => handleObservationBlur(param.id)}
                                                                        onKeyDown={(e) => handleObservationKeyDown(e, index, param.id)}
                                                                        disabled={isReadOnly || saving}
                                                                    />
                                                                ) : (
                                                                    <input 
                                                                        type="text"
                                                                        inputMode={isNumeric ? (HEMO_INTEGER_COUNT_CODES.has(code) ? "numeric" : "decimal") : undefined}
                                                                        className={`lab-input-field ${isNumeric ? 'lab-result-number-input' : ''} ${isCalculatedIndex ? 'lab-hemo-calculated' : ''}`} 
                                                                        style={{ 
                                                                            flex: 1, 
                                                                            padding: isCompactRef ? '0.35rem 0.5rem' : '0.5rem 0.75rem', 
                                                                            border: isMissing ? '2px solid #ef4444' : '1px solid #cbd5e1', 
                                                                            borderRadius: '8px',
                                                                            fontSize: isCompactRef ? '1rem' : '1.1rem',
                                                                            outline: 'none',
                                                                            backgroundColor: isMissing ? '#fef2f2' : (isCalculatedIndex ? '#f8fafc' : undefined),
                                                                            height: isCompactRef ? '36px' : 'auto',
                                                                            cursor: isCalculatedIndex ? 'default' : undefined,
                                                                            fontStyle: isCalculatedIndex ? 'italic' : undefined
                                                                        }}
                                                                        placeholder={isCalculatedIndex ? 'Calculado automaticamente' : 'Resultado...'} 
                                                                        value={isNumeric ? (isSpecialNumericExam ? (formState.value_numeric ?? formState.value_text ?? '') : (formState.value_numeric ?? '')) : (formState.value_text || '')}
                                                                        onChange={(e) => {
                                                                            if (isCalculatedIndex) return;
                                                                            let val = e.target.value;
                                                                            if (isNumeric && HEMO_INTEGER_COUNT_CODES.has(code)) {
                                                                                if (/^[\d.]+$/.test(val)) {
                                                                                    const digits = val.replace(/\./g, '');
                                                                                    val = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
                                                                                }
                                                                            }
                                                                            handleValueChange(param.id, isNumeric ? 'value_numeric' : 'value_text', val);
                                                                        }}
                                                                        onBlur={() => {
                                                                            if (isUri) {
                                                                                const currentVal = formState.value_text;
                                                                                if (typeof currentVal === 'string' && currentVal.trim() !== '') {
                                                                                    const expanded = expandUriFieldValue(param, currentVal);
                                                                                    if (expanded !== currentVal) {
                                                                                        handleValueChange(param.id, 'value_text', expanded);
                                                                                    }
                                                                                }
                                                                            }
                                                                            if (isHemo && isNumeric && isEritrogramaParameter(code)) {
                                                                                const currentVal = formState.value_numeric;
                                                                                if (currentVal !== null && currentVal !== undefined && currentVal !== '') {
                                                                                    const formatted = formatEritrogramaDecimal(currentVal);
                                                                                    if (formatted !== currentVal) {
                                                                                        handleValueChange(param.id, 'value_numeric', formatted);
                                                                                    }
                                                                                }
                                                                            }
                                                                        }}
                                                                        disabled={isReadOnly || saving}
                                                                        readOnly={isCalculatedIndex}
                                                                        aria-readonly={isCalculatedIndex ? 'true' : undefined}
                                                                        tabIndex={isCalculatedIndex ? -1 : 0}
                                                                        onKeyDown={(e) => {
                                                                            if (isCalculatedIndex) return;
                                                                            handleResultKeyDown(e, index);
                                                                        }}
                                                                        ref={(el) => inputRefs.current[index] = el}
                                                                    />
                                                                )}
                                                            </div>
                                                        </div>

                                                        {(() => {
                                                            const currentRefText = formState.reference_text !== undefined ? formState.reference_text : param.reference_text;
                                                            return (
                                                                <>
                                                                    {currentRefText && !isCompactRef && !isObservation && (
                                                                        <div className="lab-typing-ref-box" style={{ flex: 1, minWidth: '250px', background: '#f8fafc', padding: '0.5rem 0.75rem', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                                                            <span className="lab-ref-label" style={{ display: 'block', fontSize: '0.75rem', color: '#64748b', marginBottom: '0.25rem', fontWeight: 600 }}>VALOR DE REFERÊNCIA:</span>
                                                                            <div className="lab-ref-value" style={{ fontSize: '0.85rem', color: '#334155', whiteSpace: 'pre-wrap' }}>
                                                                                {currentRefText}
                                                                            </div>
                                                                        </div>
                                                                    )}
                                                                    
                                                                    {isCompactRef && !isObservation && (
                                                                        <div 
                                                                            className="lab-typing-ref-compact lab-ref-tooltip-trigger" 
                                                                            onMouseEnter={(e) => handleTooltipEnter(e, param.name, compactRefText, currentRefText)}
                                                                            onMouseLeave={handleTooltipLeave}
                                                                            onFocus={(e) => handleTooltipEnter(e, param.name, compactRefText, currentRefText)}
                                                                            onBlur={handleTooltipLeave}
                                                                            tabIndex={0}
                                                                            style={{ flex: '1 1 40%', minWidth: '150px', display: 'flex', alignItems: 'center', background: '#f8fafc', padding: '0 0.75rem', borderRadius: '8px', border: '1px solid #e2e8f0', height: '36px', cursor: 'help', outline: 'none', transition: 'all 0.2s' }}
                                                                        >
                                                                            <span style={{ fontSize: '0.85rem', color: '#475569', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                                                {compactRefText}
                                                                            </span>
                                                                        </div>
                                                                    )}
                                                                </>
                                                            );
                                                        })()}
                                                    </div>
                                                </div>
                                            </React.Fragment>
                                        );
                                    });
                                })()}

                                <div className="lab-typing-text-row" style={{ marginTop: '0.5rem' }}>
                                    <div className="lab-text-group" style={{ gridColumn: 'span 2' }}>
                                        <label>Observação Geral do Exame</label>
                                        <textarea
                                            ref={generalObsRef}
                                            placeholder="Adicionar comentário ao laudo..."
                                            disabled={isReadOnly || saving}
                                            value={generalObservation}
                                            onChange={(e) => setGeneralObservation(e.target.value)}
                                            onBlur={() => {
                                                if (typeof generalObservation === 'string' && generalObservation.trim().toUpperCase() === 'RC') {
                                                    setGeneralObservation('Repetido e confirmado');
                                                }
                                            }}
                                            onKeyDown={async (e) => {
                                                if (e.key === 'Enter') {
                                                    if (e.shiftKey) return;
                                                    e.preventDefault();
                                                    if (saving) return;
                                                    if (typeof generalObservation === 'string' && generalObservation.trim().toUpperCase() === 'RC') {
                                                        setGeneralObservation('Repetido e confirmado');
                                                    }
                                                    await salvarExameAtual();
                                                }
                                            }}
                                            style={{ minHeight: '60px', resize: 'vertical' }}
                                        />
                                    </div>
                                </div>
                            </div>

                            {feedbackMsg && (
                                <div style={{
                                    margin: '0.75rem 1rem 0 1rem',
                                    padding: '0.65rem 1rem',
                                    borderRadius: '8px',
                                    background: feedbackMsg.type === 'success' ? '#d1fae5' : '#fee2e2',
                                    color: feedbackMsg.type === 'success' ? '#047857' : '#b91c1c',
                                    border: `1px solid ${feedbackMsg.type === 'success' ? '#10b981' : '#ef4444'}`,
                                    fontWeight: 600,
                                    fontSize: '0.9rem',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.5rem'
                                }}>
                                    {feedbackMsg.type === 'success' ? <CheckCircle2 size={18} style={{ flexShrink: 0 }} /> : <AlertCircle size={18} style={{ flexShrink: 0 }} />}
                                    <span>{feedbackMsg.text}</span>
                                </div>
                            )}

                            <div className="lab-typing-footer">
                                <div className="lab-nav-buttons">
                                    <button className="lab-btn lab-btn-outline" disabled={currentExamIndex <= 0 || saving} onClick={goToPreviousExam}><ChevronLeft size={16} /> Anterior</button>
                                    <button className="lab-btn lab-btn-outline" disabled={currentExamIndex < 0 || currentExamIndex >= attendanceExams.length - 1} onClick={goToNextExam}>{'Pr\u00f3ximo'} <ChevronRight size={16} /></button>
                                </div>
                                <div className="lab-save-buttons">
                                    {!isReadOnly && (
                                        <button 
                                            className={`lab-btn ${saveStatus === 'success' ? 'lab-btn-success' : saveStatus === 'error' ? 'lab-btn-outline' : 'lab-btn-primary'}`} 
                                            onClick={salvarExameAtual} 
                                            disabled={saving || saveStatus === 'success'}
                                        >
                                            {getSaveButtonIcon()}
                                            {getSaveButtonText('Salvar este exame')}
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Histórico do Paciente */}
                    <div className="lab-card lab-history-card">
                        <div className="lab-card-header">
                            <h3 className="lab-card-title"><History size={18} /> Histórico do Paciente</h3>
                        </div>
                        <div className="lab-history-list">
                            <div className="lab-history-empty text-center" style={{ padding: '1rem', color: '#64748b', textAlign: 'center' }}>
                                <p style={{ fontSize: '0.9rem', margin: 0 }}>Histórico disponível após integração/migração dos dados anteriores.</p>
                            </div>
                        </div>
                    </div>
                    </div>
                    </div>
                </div>
            )}
        
            
            {/* Modal Unsaved Changes */}
            {showUnsavedModal && (
                <div 
                    className="unsaved-result-modal-overlay" 
                    role="dialog" 
                    aria-modal="true" 
                    aria-labelledby="unsaved-modal-title"
                >
                    <div className="unsaved-result-modal">
                        <div className="unsaved-result-modal-header">
                            <div className="unsaved-result-modal-icon">
                                <TriangleAlert size={24} />
                            </div>
                            <div>
                                <h2 id="unsaved-modal-title" className="unsaved-result-modal-title">{'Resultado n\u00e3o salvo'}</h2>
                                <p className="unsaved-result-modal-subtitle">{'Existem altera\u00e7\u00f5es n\u00e3o salvas neste exame.'}</p>
                            </div>
                        </div>
                        <div className="unsaved-result-modal-body">
                            Deseja sair sem salvar?
                        </div>
                        <div className="unsaved-result-modal-footer">
                            <button className="unsaved-btn-neutral" onClick={cancelNavigation} autoFocus>Continuar editando</button>
                            <button className="unsaved-btn-destructive" onClick={confirmNavigation}>Sair sem salvar</button>
                        </div>
                    </div>
                </div>
            )}
            
            {/* Modal de reabertura de resultado liberado */}
            {showReopenModal && (
                <div
                    className="unsaved-result-modal-overlay"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="reopen-result-modal-title"
                >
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
                                    {selectedResult?.exameCodigo} — {selectedResult?.exameNome}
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
                                className="lab-btn lab-btn-primary"
                                onClick={handleConfirmReopen}
                                disabled={reopeningResult}
                                style={{ minWidth: '150px', justifyContent: 'center' }}
                            >
                                {reopeningResult ? <Loader2 className="animate-spin" size={16} /> : <RotateCcw size={16} />}
                                {reopeningResult ? 'Reabrindo...' : 'Reabrir exame'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal de seleção para buscas com múltiplos atendimentos correspondentes */}
            {disambiguationOptions && (
                <div
                    className="unsaved-result-modal-overlay"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="disambiguation-modal-title"
                >
                    <div className="unsaved-result-modal" style={{ maxWidth: '620px', width: '92%' }}>
                        <div className="unsaved-result-modal-header" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                            <div>
                                <h2 id="disambiguation-modal-title" className="unsaved-result-modal-title">
                                    {disambiguationOptions.title}
                                </h2>
                                <p className="unsaved-result-modal-subtitle" style={{ marginTop: '0.25rem' }}>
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
                            {(disambiguationOptions.items || []).map((item) => (
                                <div
                                    key={item.id}
                                    onClick={() => openResolvedAttendanceWithCheck(item)}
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
                                                Protocolo {formatProtocolDisplay(item.protocol_number)}
                                            </span>
                                            {item.attendance_date && (
                                                <span style={{ fontSize: '0.78rem', color: '#475569', background: '#fff', padding: '0.1rem 0.45rem', borderRadius: '12px', border: '1px solid #cbd5e1' }}>
                                                    {item.attendance_date.split('-').reverse().join('/')}
                                                </span>
                                            )}
                                            <span style={{ fontSize: '0.76rem', color: '#64748b' }}>
                                                Cód. Paciente: {item.pacienteCodigo || '---'}
                                            </span>
                                        </div>
                                        <span style={{ fontWeight: 600, color: '#0f172a', fontSize: '0.88rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {item.pacienteNome}
                                        </span>
                                        <span style={{ fontSize: '0.76rem', color: '#64748b' }}>
                                            Origem: {formatAttendanceOrigin(item.attendance_origin) || '---'} • Exames: {item.examesTotal || 0} • Status: {item.statusGeral || '---'}
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        className="lab-btn lab-btn-primary"
                                        style={{ padding: '0.35rem 0.75rem', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            openResolvedAttendanceWithCheck(item);
                                        }}
                                    >
                                        Selecionar
                                    </button>
                                </div>
                            ))}
                        </div>

                        <div className="unsaved-result-modal-footer">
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

            <LabRefTooltip 
                isOpen={!!activeTooltip} 
                anchorEl={activeTooltip?.anchorEl} 
                paramName={activeTooltip?.paramName} 
                applicableRefText={activeTooltip?.applicableRefText} 
                allRefText={activeTooltip?.allRefText} 
                onClose={handleTooltipLeave} 
            />

            {showGerenciarExamesModal && (
                <LaboratorioGerenciarExamesModal
                    isOpen={showGerenciarExamesModal}
                    attendanceId={selectedAttendance?.id || currentAttendance?.id}
                    tenantId={currentTenantId}
                    attendance={currentAttendance}
                    onClose={() => setShowGerenciarExamesModal(false)}
                    onChanged={async () => {
                        const attId = currentAttendance?.id || selectedAttendance?.id || null;
                        const protocol = currentAttendance?.protocol_number || selectedAttendance?.protocol_number || null;
                        if (attId || protocol) {
                            const updated = await carregarDados(
                                {
                                    attendanceId: attId,
                                    tenantId: currentAttendance?.tenant_id || selectedAttendance?.tenant_id || currentTenantId || null,
                                    protocolNumber: protocol
                                },
                                selectedExamId
                            );
                            const remaining = updated?.[0]?.resultados || [];
                            if (remaining.length === 0) {
                                lastFocusedExamRef.current = null;
                                setSelectedAttendance(null);
                                setAttendances([]);
                                clearSelectedExamSelection(true);
                                setFormValues({});
                                setInitialFormValues({});
                                setGeneralObservation('');
                                setInitialGeneralObservation('');
                                setSelectedAnalyzer(null);
                                setIsAnalyzerChanged(false);
                                setFeedbackMsg({
                                    type: 'info',
                                    text: 'Não restam exames desta categoria neste atendimento. Retornando para a fila.'
                                });
                                setTimeout(() => setFeedbackMsg(null), 4000);
                                await executeSearch({ keepSelectedAttendance: false });
                            }
                        }
                    }}
                />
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


export default LaboratorioResultados;
