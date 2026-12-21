import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { 
    Download, Search, Printer, AlertCircle
} from 'lucide-react';
import './LaboratorioRelatorios.css';
import {
    laboratorioRelatoriosService,
    resolveTabFilters,
    buildPeriodoReport,
    buildExamesReport,
    buildOrigemReport,
    buildMedicoReport
} from '../../services/api/laboratorioRelatorios.service';
import { resolverOrigemConsulta } from '../../services/api/laboratorioConsultaUnidade.service';
import { useAuth } from '../../context/AuthContext';
import { TODAS_ORIGENS, normalizeString } from '../../utils/laboratorioHelpers';
import ExcelJS from 'exceljs';

const formatDataToBR = (dateString) => {
    if (!dateString) return '-';
    const parts = dateString.split('-');
    if (parts.length === 3) {
        return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return dateString;
};

const formatAttendanceOrigin = (originValue) => {
    if (!originValue) return '-';
    const origin = TODAS_ORIGENS.find(o => o.value === originValue);
    return origin ? origin.label : originValue;
};

const getTodayFormat = () => {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
};

// Agrupa exclusivamente os atendimentos retornados pelos filtros da aba Período.
const groupPeriodoPatients = (attendances) => {
    const patients = new Map();
    let unlinkedAttendances = 0;
    for (const att of attendances) {
        if (!att.patient_id) {
            unlinkedAttendances += 1;
            continue;
        }
        if (!patients.has(att.patient_id)) {
            patients.set(att.patient_id, {
                patientId: att.patient_id,
                codigo: att.pacienteCodigo,
                nome: att.pacienteNome,
                nascimento: att.pacienteNascimento,
                atendimentos: 0,
                exames: 0
            });
        }
        const patient = patients.get(att.patient_id);
        patient.atendimentos += 1;
        // Mesma regra do relatório de atendimentos: examesList por atendimento.
        patient.exames += (att.examesList || []).length;
    }
    const rows = [...patients.values()].sort((a, b) =>
        String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR') ||
        String(a.codigo || '').localeCompare(String(b.codigo || ''), 'pt-BR') ||
        String(a.patientId).localeCompare(String(b.patientId))
    );
    return { rows, unlinkedAttendances };
};

const LaboratorioRelatoriosContent = ({
    authLoading = false,
    activeTenantId = null,
    isConsultaUnidade = false,
    consultaOrigin = null,
    consultaStatus = 'idle',
    consultaError = null,
    onRetryConsultaOrigin = null
}) => {
    const isConsultaReady = !isConsultaUnidade || (
        consultaStatus === 'ready' &&
        Boolean(activeTenantId) &&
        Boolean(consultaOrigin)
    );

    const [activeTab, setActiveTab] = useState('periodo'); // 'periodo', 'exames', 'origem', 'medico'
    const [periodView, setPeriodView] = useState('atendimentos');

    const [formFilters, setFormFilters] = useState(() => ({
        dataInicial: getTodayFormat(),
        dataFinal: getTodayFormat(),
        codigo: '',
        origem: isConsultaUnidade ? (consultaOrigin || '') : 'Todas',
        exame: '' // id do exame selecionado
    }));

    const [loading, setLoading] = useState(false);

    const [periodResults, setPeriodResults] = useState([]);
    const [examResults, setExamResults] = useState([]);
    const [originResults, setOriginResults] = useState([]);
    const [medicoResults, setMedicoResults] = useState([]);

    const [hasSearchedByTab, setHasSearchedByTab] = useState({
        periodo: false,
        exames: false,
        origem: false,
        medico: false
    });

    const [searchErrors, setSearchErrors] = useState({
        periodo: null,
        exames: null,
        origem: null,
        medico: null
    });

    const [appliedFiltersByTab, setAppliedFiltersByTab] = useState({
        periodo: null,
        exames: null,
        origem: null,
        medico: null
    });

    const hasSearched = Boolean(hasSearchedByTab[activeTab]);
    const currentError = searchErrors[activeTab] || null;
    const activeAppliedFilters = useMemo(() => {
        if (appliedFiltersByTab[activeTab]) {
            return appliedFiltersByTab[activeTab];
        }
        if (isConsultaUnidade) {
            if (!consultaOrigin) {
                return {
                    ...resolveTabFilters(activeTab, { ...formFilters, origem: '' }),
                    origem: '',
                    attendance_origin: ''
                };
            }
            return resolveTabFilters(activeTab, { ...formFilters, origem: consultaOrigin });
        }
        return resolveTabFilters(activeTab, formFilters);
    }, [appliedFiltersByTab, activeTab, formFilters, isConsultaUnidade, consultaOrigin]);

    const periodoReport = useMemo(() => buildPeriodoReport(periodResults), [periodResults]);
    const examesReport = useMemo(
        () => buildExamesReport(examResults, appliedFiltersByTab.exames?.exam_id || ''),
        [examResults, appliedFiltersByTab.exames]
    );
    const origemReport = useMemo(() => buildOrigemReport(originResults), [originResults]);
    const medicoReport = useMemo(() => buildMedicoReport(medicoResults), [medicoResults]);

    const attendancesToRender = activeTab === 'exames' ? examesReport.rows : periodoReport.rows;
    const distinctPatientsCount = examesReport.distinctPatientsCount;
    const totalExames = periodoReport.totalExames;
    const patientPeriodReport = useMemo(() => groupPeriodoPatients(periodoReport.rows), [periodoReport.rows]);
    const isPatientPeriodView = activeTab === 'periodo' && periodView === 'pacientes';
    const periodSummary = `${patientPeriodReport.rows.length} pacientes distintos | ${periodoReport.totalRegistros} atendimentos | ${totalExames} exames vinculados${patientPeriodReport.unlinkedAttendances ? ` | ${patientPeriodReport.unlinkedAttendances} atendimento(s) sem ID de paciente` : ''}`;
    const periodPatientHeaders = ['CÓD. PACIENTE', 'PACIENTE', 'DT. NASC.', 'ATENDIMENTOS', 'EXAMES'];

    const originReportData = activeTab === 'origem' ? origemReport.rows : [];
    const totalExamesOrigem = activeTab === 'origem' ? origemReport.totalExamesOrigem : 0;
    const distinctPatientsOrigem = activeTab === 'origem' ? origemReport.distinctPatientsOrigem : 0;

    const medicoReportData = activeTab === 'medico' ? medicoReport.rows : [];
    const totalExamesMedico = activeTab === 'medico' ? medicoReport.totalExamesMedico : 0;
    const distinctMedicosCount = activeTab === 'medico' ? medicoReport.distinctMedicosCount : 0;

    // Catálogo de exames para o filtro
    const [baseExamsList, setBaseExamsList] = useState([]);
    const [examsLoadError, setExamsLoadError] = useState(null);

    // Custom Dropdown State for Origem
    const [isOriginOpen, setIsOriginOpen] = useState(false);
    const [originSearch, setOriginSearch] = useState('');
    const originRef = useRef(null);

    // Custom Dropdown State for Exame
    const [isExamOpen, setIsExamOpen] = useState(false);
    const [examSearch, setExamSearch] = useState('');
    const examRef = useRef(null);

    const fetchExams = useCallback(async () => {
        if (isConsultaUnidade && (!isConsultaReady || !activeTenantId)) {
            return;
        }
        try {
            setExamsLoadError(null);
            const exams = await laboratorioRelatoriosService.listarExamesFiltro({
                tenantId: activeTenantId
            });
            setBaseExamsList(exams.map(e => ({ id: e.id, code: e.code, name: e.name })));
        } catch (err) {
            console.error('Erro ao carregar exames para filtro:', err);
            setExamsLoadError(err?.message || 'Não foi possível carregar a lista de exames para o filtro.');
        }
    }, [activeTenantId, isConsultaUnidade, isConsultaReady]);

    useEffect(() => {
        if (!authLoading && (!isConsultaUnidade || isConsultaReady)) {
            fetchExams();
        }
    }, [authLoading, isConsultaUnidade, isConsultaReady, fetchExams]);

    useEffect(() => {
        // Isolar a regra de impressão (paisagem) exclusivamente para o ciclo de vida desta tela
        const printStyle = document.createElement('style');
        printStyle.id = 'lab-relatorio-print-style';
        printStyle.innerHTML = `@media print { @page { size: A4 landscape; margin: 10mm; } }`;
        document.head.appendChild(printStyle);

        // Click outside to close dropdowns
        const handleClickOutside = (e) => {
            if (originRef.current && !originRef.current.contains(e.target)) {
                setIsOriginOpen(false);
                setOriginSearch('');
            }
            if (examRef.current && !examRef.current.contains(e.target)) {
                setIsExamOpen(false);
                setExamSearch('');
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            const injected = document.getElementById('lab-relatorio-print-style');
            if (injected) injected.remove(); // Remove ao sair da tela, protegendo Laudos
        };
    }, []);

    const clearTabResults = (tab) => {
        if (tab === 'exames') setExamResults([]);
        else if (tab === 'origem') setOriginResults([]);
        else if (tab === 'medico') setMedicoResults([]);
        else setPeriodResults([]);
    };

    const handleBuscar = async () => {
        if (authLoading) return;
        if (isConsultaUnidade && (!isConsultaReady || !activeTenantId || !consultaOrigin)) {
            return;
        }

        const currentTab = activeTab;
        if (currentTab === 'exames' && !formFilters.exame) {
            alert('Selecione um exame para gerar o relatório.');
            return;
        }

        const effectiveFilters = resolveTabFilters(
            currentTab,
            isConsultaUnidade ? { ...formFilters, origem: consultaOrigin } : formFilters
        );

        if (
            isConsultaUnidade &&
            (effectiveFilters.origem !== consultaOrigin || effectiveFilters.attendance_origin !== consultaOrigin)
        ) {
            return;
        }

        setLoading(true);
        setHasSearchedByTab(prev => ({ ...prev, [currentTab]: true }));
        setSearchErrors(prev => ({ ...prev, [currentTab]: null }));
        setAppliedFiltersByTab(prev => ({ ...prev, [currentTab]: effectiveFilters }));

        try {
            const allItems = await laboratorioRelatoriosService.buscarAtendimentosRelatorio({
                filtros: effectiveFilters,
                tenantId: activeTenantId
            });

            const scopedItems = isConsultaUnidade
                ? (allItems || []).filter(item =>
                    String(item?.attendance_origin || '').trim() === consultaOrigin &&
                    (!item?.tenant_id || String(item.tenant_id).trim() === activeTenantId)
                )
                : allItems;

            if (currentTab === 'exames') {
                setExamResults(scopedItems);
            } else if (currentTab === 'origem') {
                setOriginResults(scopedItems);
            } else if (currentTab === 'medico') {
                setMedicoResults(scopedItems);
            } else {
                setPeriodResults(scopedItems);
            }
        } catch (error) {
            console.error('Erro ao buscar relatórios:', error);
            clearTabResults(currentTab);
            setSearchErrors(prev => ({
                ...prev,
                [currentTab]: error?.message || 'Não foi possível consultar os dados do relatório. Tente novamente.'
            }));
        } finally {
            setLoading(false);
        }
    };

    const hasPrintableOrExportableData = (!isConsultaUnidade || isConsultaReady) && !loading && !currentError && (
        activeTab === 'origem'
            ? originReportData.length > 0
            : (activeTab === 'medico' ? medicoReportData.length > 0 : (isPatientPeriodView ? patientPeriodReport.rows.length > 0 : attendancesToRender.length > 0))
    );

    const handleExportExcel = async () => {
        if ((isConsultaUnidade && !isConsultaReady) || !hasPrintableOrExportableData) return;
        
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Relatorio', {
            pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
        });

        // Colunas
        if (activeTab === 'origem') {
            worksheet.columns = [
                { key: 'codigo', width: 15 },
                { key: 'exame', width: 20 },
                { key: 'descricao', width: 70 },
                { key: 'pacientes', width: 15 },
                { key: 'quantidade', width: 15 }
            ];
        } else if (activeTab === 'medico') {
            worksheet.columns = [
                { key: 'medico', width: 40 },
                { key: 'crm', width: 20 },
                { key: 'codigo', width: 15 },
                { key: 'exame', width: 40 },
                { key: 'quantidade', width: 15 }
            ];
        } else if (isPatientPeriodView) {
            worksheet.columns = [
                { key: 'codigo', width: 20 },
                { key: 'paciente', width: 55 },
                { key: 'nascimento', width: 18 },
                { key: 'atendimentos', width: 20 },
                { key: 'exames', width: 16 }
            ];
        } else {
            worksheet.columns = [
                { key: 'data', width: 14 },
                { key: 'codigo', width: 15 },
                { key: 'paciente', width: 40 },
                { key: 'origem', width: 22 },
                { key: 'exame', width: activeTab === 'exames' ? 20 : 70 }
            ];
        }

        // Títulos e Logo (Excel)
        worksheet.getRow(1).height = 20;
        worksheet.getRow(2).height = 20;
        worksheet.getRow(3).height = 20;
        
        const lastCol = 'E';
        worksheet.mergeCells(`A1:${lastCol}1`);
        const title1 = worksheet.getCell('A1');
        title1.value = 'PREFEITURA DE BEZERROS';
        title1.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF333333' } };
        title1.alignment = { horizontal: 'center', vertical: 'bottom' };

        worksheet.mergeCells(`A2:${lastCol}2`);
        const title2 = worksheet.getCell('A2');
        title2.value = 'LABORATÓRIO';
        title2.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FF333333' } };
        title2.alignment = { horizontal: 'center', vertical: 'middle' };

        worksheet.mergeCells(`A3:${lastCol}3`);
        const title3 = worksheet.getCell('A3');
        title3.value = activeTab === 'origem' ? 'RELATÓRIO TOTAL DE EXAMES POR ORIGEM' : (activeTab === 'medico' ? 'EXAMES SOLICITADOS POR MÉDICO' : (isPatientPeriodView ? 'RELATÓRIO DE PACIENTES' : 'RELATÓRIO DE ATENDIMENTOS'));
        title3.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FF666666' } };
        title3.alignment = { horizontal: 'center', vertical: 'top' };

        try {
            const response = await fetch('/logo-bezerros.png');
            const blob = await response.blob();
            const arrayBuffer = await blob.arrayBuffer();
            
            // Calcula as dimensões reais para manter o aspect ratio original da imagem
            const imgForSize = new Image();
            const objectUrl = URL.createObjectURL(blob);
            await new Promise(resolve => {
                imgForSize.onload = resolve;
                imgForSize.src = objectUrl;
            });
            const aspectRatio = imgForSize.naturalWidth / (imgForSize.naturalHeight || 1);
            URL.revokeObjectURL(objectUrl);

            const targetHeight = 45;
            const targetWidth = targetHeight * aspectRatio;
            
            const logoId = workbook.addImage({
                buffer: arrayBuffer,
                extension: 'png',
            });
            
            worksheet.addImage(logoId, {
                tl: { col: 0.1, row: 0.2 },
                ext: { width: targetWidth, height: targetHeight },
            });
        } catch (e) {
            console.warn('Erro ao inserir logo no Excel', e);
        }

        worksheet.addRow([]); // Espaço

        // Filtros (utilizando apenas os filtros efetivos da aba ativa)
        worksheet.mergeCells(`A4:${lastCol}4`);
        const filterCell = worksheet.getCell('A4');
        const appliedExamCode = activeAppliedFilters.exam_id
            ? (baseExamsList.find(e => e.id === activeAppliedFilters.exam_id)?.code || activeAppliedFilters.exam_id)
            : 'Todos';
        const filterText = activeTab === 'origem' || activeTab === 'medico'
            ? `Período: ${formatDataToBR(activeAppliedFilters.dataInicial)} a ${formatDataToBR(activeAppliedFilters.dataFinal)} | Origem: ${activeAppliedFilters.origem}`
            : `Data Incial: ${formatDataToBR(activeAppliedFilters.dataInicial)} | Data Final: ${formatDataToBR(activeAppliedFilters.dataFinal)} | Código: ${activeAppliedFilters.patient_code || 'Todos'} | Origem: ${activeAppliedFilters.origem} | Exame: ${appliedExamCode}`;
        filterCell.value = filterText;
        filterCell.font = { name: 'Arial', size: 10, italic: true };
        
        // Resumo
        worksheet.mergeCells(`A5:${lastCol}5`);
        const summaryCell = worksheet.getCell('A5');
        summaryCell.value = activeTab === 'origem' 
            ? `${totalExamesOrigem} exames encontrados | ${originReportData.length} tipos de exame | ${distinctPatientsOrigem} pacientes distintos` 
            : (activeTab === 'medico' 
                ? `${totalExamesMedico} exames vinculados | ${distinctMedicosCount} médicos distintos`
                : (activeTab === 'periodo' ? periodSummary : `${attendancesToRender.length} registros | ${distinctPatientsCount} pacientes`));
        summaryCell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF1D4ED8' } };
        
        worksheet.addRow([]); // Espaço

        // Cabeçalho da tabela
        let headers = [];
        if (activeTab === 'origem') {
            headers = ['CÓDIGO', 'EXAME', 'DESCRIÇÃO', 'PACIENTES', 'QUANTIDADE'];
        } else if (activeTab === 'medico') {
            headers = ['MÉDICO', 'CRM', 'CÓDIGO', 'EXAME', 'QUANTIDADE'];
        } else if (isPatientPeriodView) {
            headers = periodPatientHeaders;
        } else {
            headers = ['DATA', 'CÓD. PACIENTE', 'PACIENTE', 'ORIGEM', activeTab === 'exames' ? 'EXAME' : 'EXAMES'];
        }
            
        const headerRow = worksheet.addRow(headers);
        headerRow.eachCell((cell) => {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF1E293B' } };
            cell.alignment = { vertical: 'middle', horizontal: ((activeTab === 'origem' || isPatientPeriodView) && (cell.col === 4 || cell.col === 5)) || (activeTab === 'medico' && cell.col === 5) ? 'right' : 'left' };
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            };
        });

        // Congelar cabeçalho
        worksheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 7 }];

        // Dados
        if (activeTab === 'origem') {
            originReportData.forEach((item, idx) => {
                const row = worksheet.addRow([
                    item.codigo_bpa,
                    item.exame,
                    item.descricao,
                    item.pacientes,
                    item.quantidade
                ]);
                const isEven = idx % 2 === 1; // 1-indexed visual zebra
                row.eachCell((cell, colNumber) => {
                    cell.font = { name: 'Arial', size: 10, color: { argb: 'FF334155' } };
                    cell.alignment = { vertical: 'middle', horizontal: (colNumber === 4 || colNumber === 5) ? 'right' : 'left' };
                    cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
                    if (colNumber === 1) {
                        cell.numFmt = '@';
                    }
                    if (isEven) {
                        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
                    }
                });
            });
            const totalRow = worksheet.addRow(['', '', '', 'TOTAL DE EXAMES', totalExamesOrigem]);
            totalRow.eachCell((cell, colNumber) => {
                cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF1E293B' } };
                cell.alignment = { vertical: 'middle', horizontal: colNumber === 5 ? 'right' : 'left' };
                cell.border = { top: { style: 'medium', color: { argb: 'FFCBD5E1' } } };
            });
        } else if (activeTab === 'medico') {
            medicoReportData.forEach((item, idx) => {
                const row = worksheet.addRow([
                    item.medico,
                    item.crm,
                    item.codigo,
                    item.exame,
                    item.quantidade
                ]);
                const isEven = idx % 2 === 1; // 1-indexed visual zebra
                row.eachCell((cell, colNumber) => {
                    cell.font = { name: 'Arial', size: 10, color: { argb: 'FF334155' } };
                    cell.alignment = { vertical: 'middle', horizontal: (colNumber === 5) ? 'right' : 'left' };
                    cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
                    if (isEven) {
                        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
                    }
                });
            });
        } else if (isPatientPeriodView) {
            patientPeriodReport.rows.forEach((patient, idx) => {
                const row = worksheet.addRow([
                    patient.codigo == null ? '-' : String(patient.codigo),
                    patient.nome || '-',
                    formatDataToBR(patient.nascimento),
                    patient.atendimentos,
                    patient.exames
                ]);
                row.eachCell((cell, colNumber) => {
                    cell.font = { name: 'Arial', size: 10, color: { argb: 'FF334155' } };
                    cell.alignment = { vertical: 'middle', horizontal: colNumber >= 4 ? 'right' : 'left' };
                    cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
                    if (colNumber === 1) cell.numFmt = '@';
                    if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
                });
            });
        } else {
            attendancesToRender.forEach((att, idx) => {
                const examesStr = activeTab === 'exames' ? att.exameUnico : (att.examesList || []).map(e => e.code).join(', ');
                const row = worksheet.addRow([
                    formatDataToBR(att.attendance_date),
                    att.pacienteCodigo || '-',
                    att.pacienteNome || '-',
                    formatAttendanceOrigin(att.attendance_origin),
                    examesStr || '-'
                ]);

                const isEven = idx % 2 === 1; // 1-indexed visual zebra
                row.eachCell((cell, colNumber) => {
                    cell.font = { name: 'Arial', size: 10, color: { argb: 'FF334155' } };
                    cell.alignment = { vertical: 'middle', wrapText: colNumber === 5 };
                    cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
                    if (isEven) {
                        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
                    }
                });
            });
        }

        // Download
        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const link = document.createElement('a');
        link.href = window.URL.createObjectURL(blob);
        link.download = `relatorio_${activeTab === 'periodo' ? `periodo_${periodView}` : activeTab}_${getTodayFormat()}.xlsx`;
        link.click();
    };

    const handlePrint = () => {
        if ((isConsultaUnidade && !isConsultaReady) || !hasPrintableOrExportableData) return;
        window.print();
    };

    const consultaOriginDisplayLabel = useMemo(() => {
        if (!isConsultaUnidade) return '';
        if (consultaStatus === 'loading' || consultaStatus === 'idle') return 'Validando origem...';
        if (!consultaOrigin) return 'Indisponível';
        return formatAttendanceOrigin(consultaOrigin);
    }, [isConsultaUnidade, consultaStatus, consultaOrigin]);

    // Filter Logic for Custom Dropdowns
    const originOptions = [{ value: 'Todas', label: 'Todas' }, ...TODAS_ORIGENS];
    const filteredOrigins = originOptions.filter(o => 
        normalizeString(o.label).includes(normalizeString(originSearch))
    );

    const examOptions = [{ code: '', name: 'Todos' }, ...baseExamsList];
    const filteredExams = examOptions.filter(e => 
        e.code === '' || 
        normalizeString(e.code).includes(normalizeString(examSearch)) || 
        normalizeString(e.name).includes(normalizeString(examSearch))
    );

    const tableColSpan = activeTab === 'origem' || activeTab === 'medico' || isPatientPeriodView
        ? 5
        : (activeTab === 'exames' ? 7 : 6);

    const isCurrentTabEmpty = activeTab === 'origem'
        ? originReportData.length === 0
        : (activeTab === 'medico' ? medicoReportData.length === 0 : (isPatientPeriodView ? patientPeriodReport.rows.length === 0 : attendancesToRender.length === 0));

    return (
        <div className="lab-rel-container">
            {/* Área exclusiva e independente para impressão */}
            <div className="lab-report-print">
                <div className="print-header-modern" style={{ display: 'grid', gridTemplateColumns: '120px 1fr 120px', alignItems: 'center', marginBottom: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                        <img 
                            src="/logo-bezerros.png" 
                            alt="Prefeitura" 
                            style={{ width: '110px', height: 'auto', objectFit: 'contain' }}
                            onError={(e) => { e.target.style.display = 'none'; }} 
                        />
                    </div>
                    <div style={{ textAlign: 'center' }}>
                        <h2 style={{ textAlign: 'center', margin: '0 0 4px 0' }}>PREFEITURA DE BEZERROS</h2>
                        <h3 style={{ textAlign: 'center', margin: '0 0 4px 0' }}>LABORATÓRIO</h3>
                        <h4 style={{ textAlign: 'center', margin: 0 }}>
                            {activeTab === 'origem'
                                ? 'RELATÓRIO TOTAL DE EXAMES POR ORIGEM'
                                : (activeTab === 'medico' ? 'EXAMES SOLICITADOS POR MÉDICO' : (isPatientPeriodView ? 'RELATÓRIO DE PACIENTES' : 'RELATÓRIO DE ATENDIMENTOS'))}
                        </h4>
                    </div>
                    <div></div> {/* Espaço vazio para manter os títulos perfeitamente centralizados na página */}
                </div>
                
                {activeTab === 'origem' || activeTab === 'medico' ? (
                    <div className="print-filters" style={{ display: 'flex', justifyContent: 'flex-start', gap: '10px' }}>
                        <p><strong>Período:</strong> {formatDataToBR(activeAppliedFilters.dataInicial)} a {formatDataToBR(activeAppliedFilters.dataFinal)}</p>
                        <p><strong>Origem:</strong> {activeAppliedFilters.origem}</p>
                    </div>
                ) : (
                    <div className="print-filters" style={{ display: 'flex', justifyContent: 'flex-start', gap: '10px' }}>
                        <p><strong>De:</strong> {formatDataToBR(activeAppliedFilters.dataInicial)}</p>
                        <p><strong>Até:</strong> {formatDataToBR(activeAppliedFilters.dataFinal)}</p>
                        {activeAppliedFilters.patient_code && <p><strong>Código:</strong> {activeAppliedFilters.patient_code}</p>}
                        {activeAppliedFilters.origem !== 'Todas' && <p><strong>Origem:</strong> {activeAppliedFilters.origem}</p>}
                        {activeAppliedFilters.exam_id && (
                            <p>
                                <strong>Exame:</strong>{' '}
                                {baseExamsList.find(e => e.id === activeAppliedFilters.exam_id)?.code || activeAppliedFilters.exam_id}
                            </p>
                        )}
                    </div>
                )}

                <div className="print-summary" style={{ textAlign: 'left' }}>
                    {activeTab === 'origem' ? (
                        <><strong>{totalExamesOrigem}</strong> exames encontrados | <strong>{originReportData.length}</strong> tipos de exame | <strong>{distinctPatientsOrigem}</strong> pacientes distintos</>
                    ) : activeTab === 'medico' ? (
                        <><strong>{totalExamesMedico}</strong> exames vinculados | <strong>{distinctMedicosCount}</strong> médicos distintos</>
                    ) : activeTab === 'periodo' ? (
                        <>{periodSummary}</>
                    ) : (
                        <><strong>{attendancesToRender.length}</strong> registros encontrados | <strong>{distinctPatientsCount} pacientes distintos</strong></>
                    )}
                </div>

                <table className="print-table">
                    <thead>
                        {activeTab === 'origem' ? (
                            <tr>
                                <th>CÓDIGO</th>
                                <th>EXAME</th>
                                <th>DESCRIÇÃO</th>
                                <th style={{ textAlign: 'right' }}>PACIENTES</th>
                                <th style={{ textAlign: 'right' }}>QUANTIDADE</th>
                            </tr>
                        ) : activeTab === 'medico' ? (
                            <tr>
                                <th>MÉDICO</th>
                                <th>CRM</th>
                                <th>CÓDIGO</th>
                                <th>EXAME</th>
                                <th style={{ textAlign: 'right' }}>QUANTIDADE</th>
                            </tr>
                        ) : isPatientPeriodView ? (
                            <tr>
                                {periodPatientHeaders.map((header, index) => (
                                    <th key={header} style={{ textAlign: index >= 3 ? 'right' : 'left' }}>{header}</th>
                                ))}
                            </tr>
                        ) : (
                            <tr>
                                <th style={{ width: '70px' }}>DATA</th>
                                <th style={{ width: '100px' }}>CÓD. PACIENTE</th>
                                <th>PACIENTE</th>
                                {activeTab === 'exames' && <th style={{ width: '85px' }}>DT. NASC.</th>}
                                <th style={{ width: '140px' }}>ORIGEM</th>
                                {activeTab === 'exames' ? <th style={{ width: '120px' }}>EXAME</th> : <th>EXAMES</th>}
                            </tr>
                        )}
                    </thead>
                    <tbody>
                        {activeTab === 'origem' ? (
                            <>
                                {originReportData.map((item) => (
                                    <tr key={item.exame}>
                                        <td>{item.codigo_bpa}</td>
                                        <td>{item.exame}</td>
                                        <td>{item.descricao}</td>
                                        <td style={{ textAlign: 'right' }}>{item.pacientes}</td>
                                        <td style={{ textAlign: 'right' }}>{item.quantidade}</td>
                                    </tr>
                                ))}
                                <tr style={{ fontWeight: 'bold' }}>
                                    <td colSpan={4} style={{ borderTop: '2px solid #333' }}>TOTAL DE EXAMES</td>
                                    <td style={{ textAlign: 'right', borderTop: '2px solid #333' }}>{totalExamesOrigem.toLocaleString('pt-BR')}</td>
                                </tr>
                            </>
                        ) : activeTab === 'medico' ? (
                            <>
                                {medicoReportData.map((item) => (
                                    <tr key={item.medico + item.crm + item.codigo}>
                                        <td>{item.medico}</td>
                                        <td>{item.crm}</td>
                                        <td>{item.codigo}</td>
                                        <td>{item.exame}</td>
                                        <td style={{ textAlign: 'right' }}>{item.quantidade}</td>
                                    </tr>
                                ))}
                            </>
                        ) : isPatientPeriodView ? (
                            patientPeriodReport.rows.map(patient => (
                                <tr key={patient.patientId}>
                                    <td>{patient.codigo || '-'}</td>
                                    <td>{patient.nome || '-'}</td>
                                    <td>{formatDataToBR(patient.nascimento)}</td>
                                    <td style={{ textAlign: 'right' }}>{patient.atendimentos}</td>
                                    <td style={{ textAlign: 'right' }}>{patient.exames}</td>
                                </tr>
                            ))
                        ) : (
                            attendancesToRender.map((att) => {
                                const dataFormatada = formatDataToBR(att.attendance_date);
                                const examesStr = (att.examesList || []).map(ex => ex.code).join(', ');
                                return (
                                    <tr key={att.id + (activeTab === 'exames' ? att.exameUnico : '')}>
                                        <td>{dataFormatada}</td>
                                        <td>{att.pacienteCodigo || '-'}</td>
                                        <td>{att.pacienteNome || '-'}</td>
                                        {activeTab === 'exames' && <td>{att.pacienteNascimento ? formatDataToBR(att.pacienteNascimento) : '-'}</td>}
                                        <td>{formatAttendanceOrigin(att.attendance_origin)}</td>
                                        {activeTab === 'exames' ? <td>{att.exameUnico}</td> : <td>{examesStr || '-'}</td>}
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>

                <div className="print-footer">
                    Gerado em {new Date().toLocaleDateString('pt-BR')} às {new Date().toLocaleTimeString('pt-BR', {hour: '2-digit', minute:'2-digit'})}
                </div>
            </div>

            {/* Header Tela */}
            <header className="lab-rel-header" style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: '1.5rem', marginBottom: '1.5rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', width: '100%' }}>
                    <div>
                        <h1 className="lab-title">Relatórios</h1>
                        <p className="lab-subtitle">Consultas e exportação dos atendimentos realizados pelo laboratório</p>
                    </div>
                    <div className="lab-header-actions" style={{ display: 'flex', gap: '0.75rem' }}>
                        <button className="lab-btn lab-btn-outline" onClick={handlePrint} disabled={!hasPrintableOrExportableData}>
                            <Printer size={16} /> Imprimir
                        </button>
                        <button className="lab-btn lab-btn-success" onClick={handleExportExcel} disabled={!hasPrintableOrExportableData}>
                            <Download size={16} /> Excel
                        </button>
                    </div>
                </div>

                <div className="lab-rel-tabs" style={{ display: 'flex', gap: '0.5rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0', width: '100%' }}>
                    <button 
                        type="button"
                        className={`lab-rel-tab ${activeTab === 'periodo' ? 'active' : ''}`}
                        onClick={() => setActiveTab('periodo')}
                        style={{ padding: '0.75rem 1.5rem', border: 'none', background: 'none', borderBottom: activeTab === 'periodo' ? '2px solid #2563eb' : '2px solid transparent', color: activeTab === 'periodo' ? '#2563eb' : '#64748b', fontWeight: activeTab === 'periodo' ? '600' : '500', cursor: 'pointer', fontSize: '0.95rem' }}
                    >
                        Relatórios por Período
                    </button>
                    <button 
                        type="button"
                        className={`lab-rel-tab ${activeTab === 'exames' ? 'active' : ''}`}
                        onClick={() => setActiveTab('exames')}
                        style={{ padding: '0.75rem 1.5rem', border: 'none', background: 'none', borderBottom: activeTab === 'exames' ? '2px solid #2563eb' : '2px solid transparent', color: activeTab === 'exames' ? '#2563eb' : '#64748b', fontWeight: activeTab === 'exames' ? '600' : '500', cursor: 'pointer', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                    >
                        Pacientes por Exame
                    </button>
                    <button 
                        type="button"
                        className={`lab-rel-tab ${activeTab === 'origem' ? 'active' : ''}`}
                        onClick={() => setActiveTab('origem')}
                        style={{ padding: '0.75rem 1.5rem', border: 'none', background: 'none', borderBottom: activeTab === 'origem' ? '2px solid #2563eb' : '2px solid transparent', color: activeTab === 'origem' ? '#2563eb' : '#64748b', fontWeight: activeTab === 'origem' ? '600' : '500', cursor: 'pointer', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                    >
                        Total Exames por Origem
                    </button>
                    <button 
                        type="button"
                        className={`lab-rel-tab ${activeTab === 'medico' ? 'active' : ''}`}
                        onClick={() => setActiveTab('medico')}
                        style={{ padding: '0.75rem 1.5rem', border: 'none', background: 'none', borderBottom: activeTab === 'medico' ? '2px solid #2563eb' : '2px solid transparent', color: activeTab === 'medico' ? '#2563eb' : '#64748b', fontWeight: activeTab === 'medico' ? '600' : '500', cursor: 'pointer', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                    >
                        Exames por Médico
                    </button>
                </div>
            </header>

            {/* Filtros */}
            <div className="lab-rel-filters-card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1rem', color: '#475569' }}>
                    <Search size={18} />
                    <h3 style={{ fontSize: '1rem', fontWeight: '700', margin: 0 }}>Filtros do relatório</h3>
                </div>

                {isConsultaUnidade && consultaStatus === 'error' && (
                    <div
                        role="alert"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            background: '#fef2f2',
                            border: '1px solid #fecaca',
                            color: '#b91c1c',
                            padding: '0.65rem 1rem',
                            borderRadius: '8px',
                            marginBottom: '1rem',
                            fontSize: '0.875rem'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <AlertCircle size={18} />
                            <span>{consultaError || 'Não foi possível validar a origem autorizada para consulta de relatórios.'}</span>
                        </div>
                        {activeTenantId && onRetryConsultaOrigin && (
                            <button
                                type="button"
                                onClick={onRetryConsultaOrigin}
                                style={{
                                    background: '#ffffff',
                                    border: '1px solid #fca5a5',
                                    color: '#b91c1c',
                                    borderRadius: '6px',
                                    padding: '0.25rem 0.75rem',
                                    fontWeight: '600',
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                Tentar novamente
                            </button>
                        )}
                    </div>
                )}

                {(!isConsultaUnidade || isConsultaReady) && examsLoadError && activeTab !== 'origem' && activeTab !== 'medico' && (
                    <div
                        role="alert"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            background: '#fef2f2',
                            border: '1px solid #fecaca',
                            color: '#b91c1c',
                            padding: '0.65rem 1rem',
                            borderRadius: '8px',
                            marginBottom: '1rem',
                            fontSize: '0.875rem'
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <AlertCircle size={18} />
                            <span>{examsLoadError}</span>
                        </div>
                        <button
                            type="button"
                            onClick={fetchExams}
                            style={{
                                background: '#ffffff',
                                border: '1px solid #fca5a5',
                                color: '#b91c1c',
                                borderRadius: '6px',
                                padding: '0.25rem 0.75rem',
                                fontWeight: '600',
                                cursor: 'pointer',
                                whiteSpace: 'nowrap'
                            }}
                        >
                            Tentar novamente
                        </button>
                    </div>
                )}

                <div className="lab-rel-filters-grid" style={{ gridTemplateColumns: activeTab === 'origem' || activeTab === 'medico' ? 'minmax(180px, 1.2fr) minmax(180px, 1.2fr) minmax(220px, 2fr) 150px' : 'minmax(140px, 1.2fr) minmax(140px, 1.2fr) minmax(120px, 1fr) minmax(180px, 1.5fr) minmax(180px, 1.5fr) 130px', alignItems: 'end' }}>

                    <div className="lab-filter-item">
                        <label>Data inicial</label>
                        <input 
                            type="date" 
                            value={formFilters.dataInicial}
                            onChange={(e) => setFormFilters({...formFilters, dataInicial: e.target.value})}
                        />
                    </div>
                    <div className="lab-filter-item">
                        <label>Data final</label>
                        <input 
                            type="date" 
                            value={formFilters.dataFinal}
                            onChange={(e) => setFormFilters({...formFilters, dataFinal: e.target.value})}
                        />
                    </div>

                    {activeTab !== 'origem' && activeTab !== 'medico' && (
                        <div className="lab-filter-item">
                            <label>Cód. Paciente</label>
                            <input 
                                type="text" 
                                placeholder="Apenas números..." 
                                value={formFilters.codigo}
                                onChange={(e) => {
                                    const val = e.target.value.replace(/\D/g, '');
                                    setFormFilters({...formFilters, codigo: val});
                                }}
                            />
                        </div>
                    )}
                    
                    {/* Filtro Origem */}
                    <div className="lab-filter-item" ref={originRef}>
                        <label>Origem</label>
                        <div className="lab-custom-dropdown">
                            {isConsultaUnidade ? (
                                <input
                                    type="text"
                                    value={consultaOriginDisplayLabel}
                                    readOnly
                                    disabled
                                    aria-label="Origem fixa da unidade"
                                    style={{ backgroundColor: '#f8fafc', color: '#475569', cursor: 'not-allowed' }}
                                />
                            ) : (
                                <>
                                    <input
                                        type="text"
                                        placeholder="Todas"
                                        value={isOriginOpen ? originSearch : (originOptions.find(o => o.value === formFilters.origem)?.label || 'Todas')}
                                        onChange={(e) => {
                                            setOriginSearch(e.target.value);
                                            setIsOriginOpen(true);
                                        }}
                                        onClick={() => {
                                            setIsOriginOpen(true);
                                            setOriginSearch('');
                                        }}
                                    />
                                    {isOriginOpen && (
                                        <div className="lab-custom-dropdown-list">
                                            {filteredOrigins.length > 0 ? filteredOrigins.map(o => (
                                                <div 
                                                    key={o.value} 
                                                    className={`lab-custom-dropdown-item ${formFilters.origem === o.value ? 'highlighted' : ''}`}
                                                    onClick={() => {
                                                        setFormFilters({...formFilters, origem: o.value});
                                                        setIsOriginOpen(false);
                                                    }}
                                                >
                                                    {o.label}
                                                </div>
                                            )) : <div className="lab-custom-dropdown-item" style={{color:'#94a3b8'}}>Nenhuma origem encontrada</div>}
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                    {/* Filtro Exame */}
                    {activeTab !== 'origem' && activeTab !== 'medico' && (
                        <div className="lab-filter-item" ref={examRef}>
                            <label>Exame</label>
                            <div className="lab-custom-dropdown">
                                <input
                                    type="text"
                                    placeholder="Todos"
                                    value={isExamOpen ? examSearch : (formFilters.exame ? (baseExamsList.find(e => e.id === formFilters.exame)?.name || 'Desconhecido') : 'Todos')}
                                    onChange={(e) => {
                                        setExamSearch(e.target.value);
                                        setIsExamOpen(true);
                                    }}
                                    onClick={() => {
                                        setIsExamOpen(true);
                                        setExamSearch('');
                                    }}
                                />
                                {isExamOpen && (
                                    <div className="lab-custom-dropdown-list">
                                        {filteredExams.length > 0 ? filteredExams.map(ex => (
                                            <div 
                                                key={ex.id || 'todos'}
                                                className={`lab-custom-dropdown-item ${formFilters.exame === (ex.id || '') ? 'highlighted' : ''}`}
                                                onClick={() => {
                                                    setFormFilters({...formFilters, exame: ex.id || ''});
                                                    setIsExamOpen(false);
                                                }}
                                            >
                                                {ex.code ? `${ex.code} — ${ex.name}` : ex.name}
                                            </div>
                                        )) : <div className="lab-custom-dropdown-item" style={{color:'#94a3b8'}}>Nenhum exame encontrado</div>}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    <div className="lab-filter-actions">
                        <button 
                            className="lab-btn lab-btn-primary" 
                            onClick={handleBuscar}
                            disabled={loading || authLoading || (isConsultaUnidade && !isConsultaReady)}
                        >
                            {loading ? <span className="lab-spinner" style={{width: 16, height: 16, border: '2px solid rgba(255,255,255,0.3)', borderTopColor: '#fff', borderRadius: '50%', display: 'inline-block', animation: 'spin 1s linear infinite', marginRight: 6}}></span> : <Search size={16} />}
                            {loading ? 'Buscando...' : 'Buscar'}
                        </button>
                    </div>
                </div>
            </div>

            {/* Alerta explícito de erro de consulta (nunca mascarado como zero registros) */}
            {!loading && currentError && (
                <div
                    role="alert"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '1rem',
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                        color: '#991b1b',
                        padding: '0.85rem 1.25rem',
                        borderRadius: '10px',
                        marginBottom: '1.5rem'
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <AlertCircle size={20} color="#dc2626" style={{ flexShrink: 0 }} />
                        <div>
                            <div style={{ fontWeight: '700', fontSize: '0.9rem' }}>Falha ao consultar o relatório</div>
                            <div style={{ fontSize: '0.85rem', color: '#b91c1c' }}>{currentError}</div>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={handleBuscar}
                        style={{
                            background: '#ffffff',
                            border: '1px solid #fca5a5',
                            color: '#b91c1c',
                            borderRadius: '8px',
                            padding: '0.4rem 0.9rem',
                            fontSize: '0.85rem',
                            fontWeight: '600',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap'
                        }}
                    >
                        Tentar novamente
                    </button>
                </div>
            )}

            {/* Resumo Real (exibido apenas quando a consulta concluiu sem erro) */}
            {hasSearched && !loading && !currentError && (
                <div style={{ display: 'flex', gap: '1rem', marginBottom: '1.5rem', ...(activeTab === 'periodo' ? { flexWrap: 'wrap' } : {}) }}>
                    {activeTab === 'periodo' ? (
                        <>
                            <div style={{ background: '#eff6ff', color: '#1d4ed8', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {patientPeriodReport.rows.length.toLocaleString('pt-BR')} pacientes distintos
                            </div>
                            <div style={{ background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {periodoReport.totalRegistros.toLocaleString('pt-BR')} atendimentos
                            </div>
                            <div style={{ background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {totalExames.toLocaleString('pt-BR')} exames vinculados
                            </div>
                            {patientPeriodReport.unlinkedAttendances > 0 && (
                                <div style={{ color: '#92400e', padding: '0.4rem 1rem', fontSize: '0.85rem' }}>
                                    {patientPeriodReport.unlinkedAttendances} atendimento(s) sem ID de paciente, não agrupados.
                                </div>
                            )}
                        </>
                    ) : activeTab === 'origem' ? (
                        <>
                            <div style={{ background: '#eff6ff', color: '#1d4ed8', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {totalExamesOrigem.toLocaleString('pt-BR')} exame{totalExamesOrigem !== 1 ? 's' : ''} encontrado{totalExamesOrigem !== 1 ? 's' : ''}
                            </div>
                            <div style={{ background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {originReportData.length} tipo{originReportData.length !== 1 ? 's' : ''} de exame{originReportData.length !== 1 ? 's' : ''}
                            </div>
                            <div style={{ background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {distinctPatientsOrigem.toLocaleString('pt-BR')} paciente{distinctPatientsOrigem !== 1 ? 's' : ''} distinto{distinctPatientsOrigem !== 1 ? 's' : ''}
                            </div>
                        </>
                    ) : activeTab === 'medico' ? (
                        <>
                            <div style={{ background: '#eff6ff', color: '#1d4ed8', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {totalExamesMedico.toLocaleString('pt-BR')} exame{totalExamesMedico !== 1 ? 's' : ''} vinculado{totalExamesMedico !== 1 ? 's' : ''}
                            </div>
                            <div style={{ background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {distinctMedicosCount.toLocaleString('pt-BR')} médico{distinctMedicosCount !== 1 ? 's' : ''} distinto{distinctMedicosCount !== 1 ? 's' : ''}
                            </div>
                        </>
                    ) : (
                        <>
                            <div style={{ background: '#eff6ff', color: '#1d4ed8', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {attendancesToRender.length} registro{attendancesToRender.length !== 1 ? 's' : ''} encontrado{attendancesToRender.length !== 1 ? 's' : ''}
                            </div>
                            <div style={{ background: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', padding: '0.4rem 1rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: '600' }}>
                                {activeTab === 'exames' ? `${distinctPatientsCount} paciente${distinctPatientsCount !== 1 ? 's' : ''} distinto${distinctPatientsCount !== 1 ? 's' : ''}` : `${totalExames} exame${totalExames !== 1 ? 's' : ''} vinculado${totalExames !== 1 ? 's' : ''}`}
                            </div>
                        </>
                    )}
                </div>
            )}

            {activeTab === 'periodo' && (
                <div className="lab-rel-types" role="group" aria-label="Visualização do relatório por período" style={{ marginBottom: '1rem' }}>
                    <button type="button" className={`lab-rel-type-btn ${periodView === 'atendimentos' ? 'active' : ''}`} aria-pressed={periodView === 'atendimentos'} onClick={() => setPeriodView('atendimentos')}>
                        Por atendimento
                    </button>
                    <button type="button" className={`lab-rel-type-btn ${periodView === 'pacientes' ? 'active' : ''}`} aria-pressed={periodView === 'pacientes'} onClick={() => setPeriodView('pacientes')}>
                        Por paciente
                    </button>
                </div>
            )}

            {/* Layout Principal do Relatório Atual */}
            <div className="lab-rel-layout">
                <div className="lab-rel-main-panel" style={{ gridColumn: '1 / -1' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div>
                            <h2 className="lab-rel-panel-title">
                                {activeTab === 'origem' ? 'Total de Exames por Origem' : (activeTab === 'medico' ? 'Exames Solicitados por Médico' : (isPatientPeriodView ? 'Relatório de Pacientes' : 'Relatório de Atendimentos'))}
                            </h2>
                            <p className="lab-rel-panel-subtitle">
                                {activeTab === 'origem' 
                                    ? 'Quantidade de exames realizados por tipo de procedimento.' 
                                    : (activeTab === 'medico' ? 'Exames filtrados por médico solicitante e CRM.' : (isPatientPeriodView ? 'Um registro por paciente, com os totais de atendimentos e exames nos filtros selecionados.' : 'Pacientes atendidos e exames vinculados aos filtros selecionados.'))}
                            </p>
                        </div>
                        {hasSearched && !loading && !currentError && activeTab !== 'origem' && (
                            <span style={{ fontSize: '0.9rem', color: '#64748b', fontWeight: '600' }}>
                                {activeTab === 'medico' ? medicoReportData.length : (isPatientPeriodView ? patientPeriodReport.rows.length : attendancesToRender.length)} {isPatientPeriodView ? 'pacientes' : activeTab === 'periodo' ? 'atendimentos' : 'registros'}
                            </span>
                        )}
                    </div>
                    <div className="lab-rel-table-card" style={{ marginTop: '1rem' }}>
                        <div className="lab-rel-table-wrapper" style={{ maxHeight: 'calc(100vh - 350px)', overflowY: 'auto' }}>
                            <table className="lab-rel-table" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
                                <thead style={{ position: 'sticky', top: 0, zIndex: 10 }}>
                                    <tr>
                                    {activeTab === 'origem' ? (
                                        <>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>CÓDIGO</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>EXAME</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc', width: '100%' }}>DESCRIÇÃO</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc', textAlign: 'right' }}>PACIENTES</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc', textAlign: 'right' }}>QUANTIDADE</th>
                                        </>
                                    ) : activeTab === 'medico' ? (
                                        <>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>MÉDICO</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>CRM</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>CÓDIGO</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc', width: '100%' }}>EXAME</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc', textAlign: 'right' }}>QUANTIDADE</th>
                                        </>
                                    ) : isPatientPeriodView ? (
                                        <>
                                            {periodPatientHeaders.map((header, index) => (
                                                <th key={header} style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc', textAlign: index >= 3 ? 'right' : 'left', ...(index === 1 ? { width: '40%' } : {}) }}>{header}</th>
                                            ))}
                                        </>
                                    ) : (
                                        <>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>DATA</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>CÓD. PACIENTE</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc', width: '40%' }}>PACIENTE</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>DT. NASC.</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>MÉDICO</th>
                                            <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>ORIGEM</th>
                                            {activeTab === 'exames' && <th style={{ borderBottom: '2px solid #e2e8f0', background: '#f8fafc' }}>EXAME</th>}
                                        </>
                                    )}
                                    </tr>
                                </thead>
                                <tbody>
                                    {loading ? (
                                        <tr>
                                            <td colSpan={tableColSpan} style={{ textAlign: 'center', padding: '3rem' }}>
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem', color: '#64748b' }}>
                                                    <span className="lab-spinner" style={{width: 24, height: 24, border: '3px solid rgba(59,130,246,0.2)', borderTopColor: '#3b82f6', borderRadius: '50%', animation: 'spin 1s linear infinite'}}></span>
                                                    <span>Carregando dados...</span>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : currentError ? (
                                        <tr>
                                            <td colSpan={tableColSpan} style={{ textAlign: 'center', padding: '4rem', color: '#991b1b' }}>
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
                                                    <AlertCircle size={32} color="#dc2626" />
                                                    <span style={{ fontSize: '1rem', fontWeight: '600' }}>Não foi possível carregar os dados do relatório.</span>
                                                    <span style={{ fontSize: '0.9rem', color: '#b91c1c', maxWidth: '640px' }}>{currentError}</span>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : hasSearched && isCurrentTabEmpty ? (
                                        <tr>
                                            <td colSpan={tableColSpan} style={{ textAlign: 'center', padding: '4rem', color: '#64748b' }}>
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
                                                    <AlertCircle size={32} color="#94a3b8" />
                                                    <span style={{ fontSize: '1rem', fontWeight: '500' }}>Nenhum resultado encontrado.</span>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : hasSearched ? (
                                        activeTab === 'origem' ? (
                                            <>
                                                {originReportData.map((item, idx) => (
                                                    <tr key={item.exame} className={idx % 2 === 0 ? 'lab-row-even' : 'lab-row-odd'}>
                                                        <td>{item.codigo_bpa}</td>
                                                        <td style={{ fontWeight: '500' }}>{item.exame}</td>
                                                        <td>{item.descricao}</td>
                                                        <td style={{ textAlign: 'right', fontWeight: '500' }}>{item.pacientes}</td>
                                                        <td style={{ textAlign: 'right', fontWeight: '500' }}>{item.quantidade}</td>
                                                    </tr>
                                                ))}
                                                <tr style={{ background: '#f8fafc', fontWeight: 'bold' }}>
                                                    <td colSpan={4} style={{ borderTop: '2px solid #e2e8f0', paddingTop: '12px', paddingBottom: '12px' }}>TOTAL DE EXAMES</td>
                                                    <td style={{ textAlign: 'right', borderTop: '2px solid #e2e8f0', paddingTop: '12px', paddingBottom: '12px' }}>{totalExamesOrigem.toLocaleString('pt-BR')}</td>
                                                </tr>
                                            </>
                                        ) : activeTab === 'medico' ? (
                                            <>
                                                {medicoReportData.map((item, idx) => (
                                                    <tr key={item.medico + item.crm + item.codigo} className={idx % 2 === 0 ? 'lab-row-even' : 'lab-row-odd'}>
                                                        <td style={{ fontWeight: '500', color: item.medico === 'NÃO INFORMADO' ? '#94a3b8' : '#1e293b' }}>{item.medico}</td>
                                                        <td>{item.crm}</td>
                                                        <td>{item.codigo}</td>
                                                        <td style={{ fontWeight: '500' }}>{item.exame}</td>
                                                        <td style={{ textAlign: 'right', fontWeight: '500' }}>{item.quantidade}</td>
                                                    </tr>
                                                ))}
                                            </>
                                        ) : isPatientPeriodView ? (
                                            patientPeriodReport.rows.map((patient, index) => (
                                                <tr key={patient.patientId} className={index % 2 === 0 ? 'lab-row-even' : 'lab-row-odd'}>
                                                    <td style={{ fontWeight: '600', color: '#2563eb' }}>{patient.codigo || '-'}</td>
                                                    <td style={{ fontWeight: '700', color: '#1e293b' }}>{patient.nome || '-'}</td>
                                                    <td style={{ whiteSpace: 'nowrap' }}>{formatDataToBR(patient.nascimento)}</td>
                                                    <td style={{ textAlign: 'right', fontWeight: '500' }}>{patient.atendimentos}</td>
                                                    <td style={{ textAlign: 'right', fontWeight: '500' }}>{patient.exames}</td>
                                                </tr>
                                            ))
                                        ) : (
                                            attendancesToRender.map((att, index) => {
                                                const isEven = index % 2 === 0;
                                                const examesList = att.examesList || [];
                                                return (
                                                    <React.Fragment key={att.id + (activeTab === 'exames' ? att.exameUnico : '')}>
                                                        <tr className={isEven ? 'lab-row-even' : 'lab-row-odd'} style={{ borderBottom: activeTab === 'periodo' ? 'none' : undefined }}>
                                                            <td style={{ whiteSpace: 'nowrap' }}>{formatDataToBR(att.attendance_date)}</td>
                                                            <td style={{ fontWeight: '600', color: '#2563eb' }}>{att.pacienteCodigo || '-'}</td>
                                                            <td style={{ fontWeight: '700', color: '#1e293b' }}>{att.pacienteNome || '-'}</td>
                                                            <td>{formatDataToBR(att.pacienteNascimento)}</td>
                                                            <td style={{ maxWidth: '100px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={att.medico || '-'}>{att.medico || '-'}</td>
                                                            <td style={{ fontSize: '0.85rem' }}>
                                                                <span className="lab-badge-origin">{formatAttendanceOrigin(att.attendance_origin)}</span>
                                                            </td>
                                                            {activeTab === 'exames' && <td style={{ fontWeight: 'bold' }}>{att.exameUnico}</td>}
                                                        </tr>
                                                        {activeTab === 'periodo' && (
                                                            <tr className={isEven ? 'lab-row-even' : 'lab-row-odd'}>
                                                                <td colSpan="6" style={{ padding: '4px 12px 12px 12px', fontSize: '0.8rem', color: '#475569', borderTop: 'none' }}>
                                                                    {examesList.length > 0 ? (
                                                                        <>
                                                                            <span style={{ fontWeight: '600' }}>Exames:</span>{' '}
                                                                            {examesList.map((ex, i) => (
                                                                                <React.Fragment key={ex.code}>
                                                                                    <span>{ex.code}</span>
                                                                                    {i < examesList.length - 1 && <span style={{ margin: '0 4px', color: '#9ca3af' }}>|</span>}
                                                                                </React.Fragment>
                                                                            ))}
                                                                        </>
                                                                    ) : (
                                                                        <span style={{ color: '#94a3b8' }}>Nenhum exame vinculado</span>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        )}
                                                    </React.Fragment>
                                                );
                                            })
                                        )
                                    ) : (
                                        <tr>
                                            <td colSpan={tableColSpan} style={{ textAlign: 'center', padding: '4rem', color: '#64748b' }}>
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
                                                    <Search size={32} color="#94a3b8" />
                                                    <span style={{ fontSize: '1rem', fontWeight: '500' }}>
                                                        {activeTab === 'origem' 
                                                            ? 'Preencha os filtros e clique em Buscar para exibir os exames.'
                                                            : (isPatientPeriodView ? 'Preencha os filtros e clique em Buscar para exibir os pacientes.' : 'Preencha os filtros e clique em Buscar para exibir os atendimentos.')}
                                                    </span>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>

            <style dangerouslySetInnerHTML={{__html: `
                @keyframes spin { 100% { transform: rotate(360deg); } }
            `}} />
        </div>
    );
};

const LaboratorioRelatorios = () => {
    const { authUser, tenantLink, isSuperAdmin, loading: authLoading } = useAuth();
    const userId = authUser?.id || null;
    const role = isSuperAdmin ? 'SUPERADMIN' : (tenantLink?.role || 'VISUALIZADOR');
    const isConsultaUnidade = !isSuperAdmin && tenantLink?.role === 'CONSULTA_UNIDADE';
    const consultaTenantId = typeof tenantLink?.tenant_id === 'string' && tenantLink.tenant_id.trim()
        ? tenantLink.tenant_id.trim()
        : null;
    const activeTenantId = isConsultaUnidade ? consultaTenantId : (tenantLink?.tenant_id || null);
    const scopeIdentity = `${userId || 'anon'}:${consultaTenantId || 'no-tenant'}`;

    const [consultaScope, setConsultaScope] = useState({
        identity: null,
        status: 'idle',
        origin: null,
        error: null
    });
    const [retryCount, setRetryCount] = useState(0);

    useEffect(() => {
        if (authLoading || !isConsultaUnidade) {
            return undefined;
        }

        if (!consultaTenantId) {
            setConsultaScope({
                identity: scopeIdentity,
                status: 'error',
                origin: null,
                error: 'Não foi possível identificar a unidade ativa para consultar os relatórios.'
            });
            return undefined;
        }

        let cancelled = false;
        setConsultaScope({
            identity: scopeIdentity,
            status: 'loading',
            origin: null,
            error: null
        });

        resolverOrigemConsulta(consultaTenantId)
            .then((authorizedOrigin) => {
                if (cancelled) return;
                setConsultaScope({
                    identity: scopeIdentity,
                    status: 'ready',
                    origin: authorizedOrigin,
                    error: null
                });
            })
            .catch((err) => {
                if (cancelled) return;
                console.error('Erro ao resolver origem autorizada para relatórios:', err);
                setConsultaScope({
                    identity: scopeIdentity,
                    status: 'error',
                    origin: null,
                    error: 'Não foi possível validar a origem autorizada para consulta de relatórios.'
                });
            });

        return () => {
            cancelled = true;
        };
    }, [authLoading, isConsultaUnidade, scopeIdentity, consultaTenantId, retryCount]);

    if (authLoading) {
        return (
            <div className="lab-rel-container">
                <div className="lab-rel-filters-card" style={{ textAlign: 'center', padding: '3rem', color: '#64748b' }}>
                    Carregando relatórios...
                </div>
            </div>
        );
    }

    const isScopeCurrent = consultaScope.identity === scopeIdentity;
    const effectiveStatus = !isConsultaUnidade
        ? 'ready'
        : (!consultaTenantId
            ? 'error'
            : (isScopeCurrent ? consultaScope.status : 'loading'));
    const effectiveOrigin = isConsultaUnidade && isScopeCurrent && consultaScope.status === 'ready'
        ? consultaScope.origin
        : null;
    const effectiveError = isConsultaUnidade
        ? (!consultaTenantId
            ? 'Não foi possível identificar a unidade ativa para consultar os relatórios.'
            : (isScopeCurrent ? consultaScope.error : null))
        : null;

    const contentKey = isConsultaUnidade
        ? `consulta:${userId || 'anon'}:${consultaTenantId || 'no-tenant'}:${effectiveOrigin || 'unready'}`
        : `geral:${userId || 'anon'}:${activeTenantId || 'no-tenant'}:${role}`;

    return (
        <LaboratorioRelatoriosContent
            key={contentKey}
            authLoading={authLoading}
            activeTenantId={activeTenantId}
            isConsultaUnidade={isConsultaUnidade}
            consultaOrigin={effectiveOrigin}
            consultaStatus={effectiveStatus}
            consultaError={effectiveError}
            onRetryConsultaOrigin={() => setRetryCount(c => c + 1)}
        />
    );
};

export default LaboratorioRelatorios;
