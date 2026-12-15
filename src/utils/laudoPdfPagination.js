import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import { formatProtocolDisplay } from './laboratorioHelpers';
import { isCitologiaExam } from './citologiaHelpers';

const PDF_PAGE_WIDTH_MM = 210;
const PDF_PAGE_HEIGHT_MM = 297;
const PDF_MARGIN_LEFT_MM = 10;
const PDF_MARGIN_RIGHT_MM = 10;
const PDF_MARGIN_BOTTOM_MM = 10;
const PDF_FIRST_PAGE_MARGIN_TOP_MM = 10;
const PDF_CONTINUATION_MARGIN_TOP_MM = 26;

const PDF_INNER_WIDTH_MM = PDF_PAGE_WIDTH_MM - PDF_MARGIN_LEFT_MM - PDF_MARGIN_RIGHT_MM; // 190mm
const PDF_FIRST_PAGE_INNER_HEIGHT_MM = PDF_PAGE_HEIGHT_MM - PDF_FIRST_PAGE_MARGIN_TOP_MM - PDF_MARGIN_BOTTOM_MM; // 277mm
const PDF_CONTINUATION_INNER_HEIGHT_MM = PDF_PAGE_HEIGHT_MM - PDF_CONTINUATION_MARGIN_TOP_MM - PDF_MARGIN_BOTTOM_MM; // 261mm

const PAGE_SAFE_MARGIN_PX = 3;
// Hemogramas que quase cabem em A4 podem ser reduzidos proporcionalmente,
// sem recortes. Abaixo deste limite, manter a paginação multipágina.
const HEMO_MIN_SINGLE_PAGE_SCALE = 0.90;
const SPLITTABLE_TEXT_THRESHOLD_PX = 140;
const MAX_SINGLE_CHUNK_CHARS = 240;

const CLINICAL_ITEM_SELECTOR = [
    '[data-pdf-clinical-item="true"]',
    '.hemo-eritro-grid.row',
    '.hemo-eritro-grid:not(.header)',
    '.hemo-leuco-grid:not(.header)',
    '.hemo-series-item',
    '.laudo-citologia-paragraph-block',
    '.laudo-citologia-technical-note'
].join(', ');

const STANDARD_TABULAR_ROW_SELECTOR = [
    '[data-pdf-standard-tabular-row="true"]',
    '.hemo-eritro-grid.row'
].join(', ');

const SECTION_HEADER_SELECTOR = [
    '[data-pdf-section-header="true"]',
    '.hemo-section-title',
    '.hemo-eritro-grid.header',
    '.hemo-leuco-grid.header',
    '.hemo-series-title'
].join(', ');

const ATOMIC_BLOCK_SELECTOR = [
    '.hemo-header',
    '.hemo-patient-box',
    '.hemo-exam-title-bar',
    '.laudo-citologia-header-block',
    SECTION_HEADER_SELECTOR,
    CLINICAL_ITEM_SELECTOR,
    '.hemo-report-bottom'
].join(', ');

const SPLITTABLE_TEXT_SELECTOR = [
    '[data-pdf-splittable-text="true"]',
    '.hemo-series-text'
].join(', ');

function isElementVisible(el, win) {
    if (!el) return false;
    if (win && typeof win.getComputedStyle === 'function') {
        const style = win.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
            return false;
        }
    }
    const rect = el.getBoundingClientRect();
    return Number.isFinite(rect.height) && rect.height > 0 && Number.isFinite(rect.width) && rect.width > 0;
}

function nextAnimationFrame(win) {
    if (typeof win?.requestAnimationFrame === 'function') {
        return new Promise((resolve) => win.requestAnimationFrame(() => resolve()));
    }
    return new Promise((resolve) => setTimeout(resolve, 16));
}

/**
 * Aguarda carregamento de fontes, decodificação de imagens e estabilização de layout.
 */
export async function waitForPdfContainerReady(container) {
    if (!container) return;
    const doc = container.ownerDocument || document;
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

    if (doc.fonts && doc.fonts.ready) {
        try {
            await doc.fonts.ready;
        } catch {
            // Prossegue caso a Font Loading API falhe
        }
    }

    const images = Array.from(container.querySelectorAll('img'));
    await Promise.all(
        images.map((img) => {
            if (win) {
                const style = win.getComputedStyle(img);
                if (style.display === 'none' || style.visibility === 'hidden') {
                    return Promise.resolve();
                }
            }
            const src = img.getAttribute('src');
            if (!src) {
                img.style.display = 'none';
                return Promise.resolve();
            }
            if (img.complete) {
                if (img.naturalWidth === 0) {
                    img.style.display = 'none';
                    return Promise.resolve();
                }
                return typeof img.decode === 'function'
                    ? img.decode().catch(() => {})
                    : Promise.resolve();
            }
            return new Promise((resolve) => {
                let finished = false;
                const finish = (failed = false) => {
                    if (finished) return;
                    finished = true;
                    clearTimeout(timer);
                    if (failed || img.naturalWidth === 0) {
                        img.style.display = 'none';
                    }
                    resolve();
                };
                const timer = setTimeout(() => finish(false), 4000);
                img.addEventListener('load', () => {
                    if (typeof img.decode === 'function') {
                        img.decode().catch(() => {}).finally(() => finish(false));
                    } else {
                        finish(false);
                    }
                }, { once: true });
                img.addEventListener('error', () => finish(true), { once: true });
            });
        })
    );

    void container.offsetHeight;
    await nextAnimationFrame(win);
    await nextAnimationFrame(win);
    void container.offsetHeight;
}

/**
 * Calcula as métricas de página em pixels CSS e pixels de canvas, considerando
 * a área útil de 190mm de largura, 277mm na 1ª página (margens 10/10mm) e
 * 261mm nas páginas de continuação (margem superior 26mm para o cabeçalho + 10mm inferior).
 */
export function computeHtml2PdfPageMetrics(
    containerWidthPx,
    scale = 2,
    continuationRatio = PDF_CONTINUATION_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM,
    firstPageRatio = PDF_FIRST_PAGE_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM
) {
    const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 2;
    const safeContRatio =
        Number.isFinite(continuationRatio) && continuationRatio > 0
            ? continuationRatio
            : PDF_CONTINUATION_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM;
    const safeFirstRatio =
        Number.isFinite(firstPageRatio) && firstPageRatio > 0
            ? firstPageRatio
            : PDF_FIRST_PAGE_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM;
    const safeWidth = Number.isFinite(containerWidthPx) && containerWidthPx > 0 ? containerWidthPx : 718;

    const canvasWidth = Math.max(1, Math.floor(Math.ceil(safeWidth) * safeScale));
    const firstPageCanvasHeight = Math.max(1, Math.floor(canvasWidth * safeFirstRatio));
    const canvasPageHeight = Math.max(1, Math.floor(canvasWidth * safeContRatio));

    const firstPageCssHeight = firstPageCanvasHeight / safeScale;
    const cssPageHeight = canvasPageHeight / safeScale;

    const getPageTopCss = (pageIndex) => {
        if (pageIndex <= 0) return 0;
        return firstPageCssHeight + (pageIndex - 1) * cssPageHeight;
    };

    const getPageBottomCss = (pageIndex) => {
        if (pageIndex <= 0) return firstPageCssHeight;
        return firstPageCssHeight + pageIndex * cssPageHeight;
    };

    const getPageHeightCss = (pageIndex) => (pageIndex <= 0 ? firstPageCssHeight : cssPageHeight);

    const getPageIndexAtCss = (offsetCss) => {
        const y = Math.max(0, offsetCss);
        if (y < firstPageCssHeight) return 0;
        return 1 + Math.floor((y - firstPageCssHeight) / cssPageHeight);
    };

    return {
        scale: safeScale,
        innerRatio: safeContRatio,
        firstPageRatio: safeFirstRatio,
        canvasWidth,
        firstPageCanvasHeight,
        canvasPageHeight,
        firstPageCssHeight,
        cssPageHeight,
        getPageTopCss,
        getPageBottomCss,
        getPageHeightCss,
        getPageIndexAtCss
    };
}

function getContentVisualBottom(container, reportContainer, win) {
    const containerTop = container.getBoundingClientRect().top;
    const scope = reportContainer || container;
    let maxBottom = 0;

    const candidates = [
        scope.querySelector('.hemo-header'),
        scope.querySelector('.hemo-patient-box'),
        scope.querySelector('.hemo-exam-title-bar'),
        scope.querySelector('.hemo-report-bottom'),
        scope.querySelector('.hemo-signature-area'),
        scope.querySelector('.hemo-footer-address'),
        ...Array.from(scope.querySelectorAll('svg, img')),
        ...Array.from(scope.querySelectorAll(ATOMIC_BLOCK_SELECTOR))
    ].filter(Boolean);

    candidates.forEach((el) => {
        if (!isElementVisible(el, win)) return;
        const rect = el.getBoundingClientRect();
        const relBottom = rect.bottom - containerTop;
        if (Number.isFinite(relBottom) && relBottom > maxBottom) {
            maxBottom = relBottom;
        }
    });

    if (maxBottom <= 0) {
        const rect = scope.getBoundingClientRect();
        maxBottom = Math.max(0, rect.bottom - containerTop);
    }

    return maxBottom;
}

function isSectionHeaderElement(el) {
    if (!el || typeof el.matches !== 'function') return false;
    return el.matches(SECTION_HEADER_SELECTOR);
}

/**
 * Subdivide textos livres muito extensos em parágrafos/sentenças atômicas apenas no clone temporário,
 * impedindo que blocos maiores que uma página sofram corte horizontal no meio de uma linha de texto.
 */
function splitLongTextBlocksInClone(scope, doc, win) {
    const textNodes = Array.from(scope.querySelectorAll(SPLITTABLE_TEXT_SELECTOR));

    textNodes.forEach((textEl) => {
        if (!isElementVisible(textEl, win)) return;
        const rect = textEl.getBoundingClientRect();
        if (rect.height < SPLITTABLE_TEXT_THRESHOLD_PX) return;
        if (textEl.getAttribute('data-pdf-split-applied') === 'true') return;

        const rawText = textEl.textContent || '';
        if (!rawText.trim()) return;

        // Preserve todos os caracteres, inclusive pontuação, espaços e quebras originais.
        // Divida apenas entre palavras; nunca descarte partes do texto clínico.
        const chunks = [];
        rawText.split(/(\r\n|\n|\r)/).forEach((line, index) => {
            if (index % 2 === 1) {
                chunks.push({ text: line, lineBreak: true });
                return;
            }
            const tokens = line.match(/\S+[^\S\r\n]*|[^\S\r\n]+/g) || [];
            let buffer = '';
            tokens.forEach((token) => {
                if (buffer && buffer.length + token.length > MAX_SINGLE_CHUNK_CHARS) {
                    chunks.push({ text: buffer });
                    buffer = '';
                }
                buffer += token;
            });
            chunks.push({ text: buffer });
        });

        if (chunks.filter((chunk) => !chunk.lineBreak).length <= 1) return;
        if (chunks.map((chunk) => chunk.text).join('') !== rawText) return;

        const parentItem = textEl.closest('.hemo-series-item');
        if (parentItem) {
            parentItem.setAttribute('data-pdf-split-container', 'true');
        }

        textEl.setAttribute('data-pdf-split-applied', 'true');
        textEl.textContent = '';
        textEl.style.whiteSpace = 'normal';

        chunks.forEach((chunk) => {
            if (chunk.lineBreak) {
                textEl.appendChild(doc.createTextNode(chunk.text));
                return;
            }
            const lineDiv = doc.createElement('div');
            lineDiv.setAttribute('data-pdf-clinical-item', 'true');
            lineDiv.style.whiteSpace = 'pre-wrap';
            lineDiv.style.overflowWrap = 'anywhere';
            lineDiv.style.wordBreak = 'break-word';
            lineDiv.style.margin = '0';
            lineDiv.style.padding = '0';
            if (chunk.text === '') lineDiv.style.minHeight = '1em';
            lineDiv.textContent = chunk.text;
            textEl.appendChild(lineDiv);
        });
    });
}

function insertPageSpacerBefore(container, targetEl, desiredTopCss) {
    if (!targetEl || !targetEl.parentNode) return null;
    const doc = targetEl.ownerDocument || document;
    const containerTop = container.getBoundingClientRect().top;
    const currentTop = targetEl.getBoundingClientRect().top - containerTop;
    const delta = desiredTopCss - currentTop;

    if (delta <= 0.5) return null;

    const initialHeight = Math.ceil(delta);
    const spacer = doc.createElement('div');
    spacer.setAttribute('data-pdf-page-spacer', 'true');
    spacer.style.display = 'block';
    spacer.style.width = '100%';
    spacer.style.height = `${initialHeight}px`;
    spacer.style.minHeight = `${initialHeight}px`;
    spacer.style.margin = '0';
    spacer.style.padding = '0';
    spacer.style.border = '0';
    spacer.style.flex = '0 0 auto';

    targetEl.parentNode.insertBefore(spacer, targetEl);

    const updatedContainerTop = container.getBoundingClientRect().top;
    const actualTop = targetEl.getBoundingClientRect().top - updatedContainerTop;
    if (actualTop + 0.5 < desiredTopCss) {
        const extra = Math.ceil(desiredTopCss - actualTop);
        const adjusted = initialHeight + extra;
        spacer.style.height = `${adjusted}px`;
        spacer.style.minHeight = `${adjusted}px`;
    }

    return spacer;
}

function resolvePullTargetWithHeaders(clinicalEl, reportMain, allClinicalItems) {
    if (!clinicalEl) return null;

    const parentSection = clinicalEl.closest
        ? clinicalEl.closest('.hemo-section, .hemo-series-block, [data-pdf-section-group="true"]')
        : null;

    if (parentSection && (!reportMain || reportMain.contains(parentSection))) {
        const clinicalInsideSection = allClinicalItems.filter((item) => parentSection.contains(item));
        if (clinicalInsideSection.length === 1 && clinicalInsideSection[0] === clinicalEl) {
            return parentSection;
        }
    }

    let target = clinicalEl;
    let prev = target.previousElementSibling;
    while (prev) {
        if (prev.getAttribute && prev.getAttribute('data-pdf-page-spacer') === 'true') {
            prev = prev.previousElementSibling;
            continue;
        }
        if (isSectionHeaderElement(prev)) {
            target = prev;
            prev = prev.previousElementSibling;
            continue;
        }
        break;
    }

    return target;
}

/**
 * Prepara deterministicamente a paginação do container off-screen (190mm)
 * antes da captura em canvas, sem utilizar maxHeight/overflow:hidden destrutivos
 * (impedindo qualquer corte ou perda de conteúdo clínico).
 */
export function prepareIndividualPdfContainerPagination(container, options = {}) {
    if (!container) {
        return {
            expectedPages: 1,
            maxDomContentPage: 1,
            pagesWithClinicalContent: new Set([1]),
            pagesWithTabularParameters: new Set([1]),
            firstPageCssHeight: 1046,
            cssPageHeight: 986
        };
    }

    const doc = container.ownerDocument || document;
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

    // Nunca truncar o container com maxHeight/overflow:hidden
    container.style.maxHeight = 'none';
    container.style.overflow = 'visible';

    // Remove espaçadores anteriores caso reexecutado
    Array.from(container.querySelectorAll('[data-pdf-page-spacer="true"]')).forEach((node) => {
        if (node.parentNode) node.parentNode.removeChild(node);
    });

    const containerRect = container.getBoundingClientRect();
    const metrics = computeHtml2PdfPageMetrics(
        containerRect.width,
        options.scale,
        options.innerRatio,
        options.firstPageRatio
    );
    const {
        firstPageCssHeight,
        cssPageHeight,
        getPageBottomCss,
        getPageHeightCss,
        getPageIndexAtCss
    } = metrics;

    const reportContainer = container.querySelector('.hemo-compact-container');
    const reportMain = container.querySelector('.hemo-report-main');
    const reportBottom = container.querySelector('.hemo-report-bottom');
    const signatureArea = container.querySelector('.hemo-signature-area');
    const footerAddress = container.querySelector('.hemo-footer-address');

    // Remove min-height artificial do card de tela para medir a altura real do conteúdo em 190mm
    if (reportContainer) {
        reportContainer.style.setProperty('min-height', '0px', 'important');
        reportContainer.style.setProperty('height', 'auto', 'important');
    }
    if (reportMain) {
        reportMain.style.flex = '0 0 auto';
    }
    if (reportBottom) {
        reportBottom.style.marginTop = '0px';
    }

    // Fase 1A: Verifica se todo o laudo (conteúdo clínico + assinatura + rodapé com espaçamento padrão) cabe em 1 página
    const naturalVisualBottom = getContentVisualBottom(container, reportContainer, win);
    if (naturalVisualBottom <= firstPageCssHeight - PAGE_SAFE_MARGIN_PX) {
        // Se cabe com folga na página 1, ancora assinatura/rodapé na base útil da folha A4 sem ultrapassar 1 página
        if (reportContainer && reportBottom) {
            const targetSinglePageHeight = Math.floor(firstPageCssHeight - 8);
            if (naturalVisualBottom < targetSinglePageHeight - 12) {
                reportContainer.style.setProperty('min-height', `${targetSinglePageHeight}px`, 'important');
                reportBottom.style.marginTop = 'auto';
                const anchoredBottom = getContentVisualBottom(container, reportContainer, win);
                if (anchoredBottom > firstPageCssHeight - 2) {
                    reportContainer.style.setProperty('min-height', '0px', 'important');
                    reportBottom.style.marginTop = '0px';
                }
            }
        }
        return {
            expectedPages: 1,
            maxDomContentPage: 1,
            pagesWithClinicalContent: new Set([1]),
            pagesWithTabularParameters: new Set([1]),
            firstPageCssHeight,
            cssPageHeight
        };
    }

    // Fase 1B: Verifica se apenas o espaçamento vertical acima da assinatura/rodapé causou transbordo residual próximo ao limite
    if (reportContainer) {
        const prevBottomPaddingTop = reportBottom ? reportBottom.style.paddingTop : '';
        const prevSigMarginBottom = signatureArea ? signatureArea.style.marginBottom : '';
        const prevFooterPaddingTop = footerAddress ? footerAddress.style.paddingTop : '';
        const prevFooterMarginBottom = footerAddress ? footerAddress.style.marginBottom : '';

        if (reportBottom) reportBottom.style.paddingTop = '10px';
        if (signatureArea) signatureArea.style.marginBottom = '6px';
        if (footerAddress) {
            footerAddress.style.paddingTop = '4px';
            footerAddress.style.marginBottom = '0px';
        }

        const compactVisualBottom = getContentVisualBottom(container, reportContainer, win);
        if (compactVisualBottom <= firstPageCssHeight - PAGE_SAFE_MARGIN_PX) {
            return {
                expectedPages: 1,
                maxDomContentPage: 1,
                pagesWithClinicalContent: new Set([1]),
                pagesWithTabularParameters: new Set([1]),
                firstPageCssHeight,
                cssPageHeight
            };
        }

        // Necessita legitimamente de 2+ páginas: restaura espaçamentos naturais do bloco de assinatura/rodapé
        if (reportBottom) reportBottom.style.paddingTop = prevBottomPaddingTop;
        if (signatureArea) signatureArea.style.marginBottom = prevSigMarginBottom;
        if (footerAddress) {
            footerAddress.style.paddingTop = prevFooterPaddingTop;
            footerAddress.style.marginBottom = prevFooterMarginBottom;
        }
    }

    // Subdivide textos contínuos muito longos em parágrafos/sentenças atômicas para evitar corte no meio de linhas
    const scope = reportContainer || container;
    splitLongTextBlocksInClone(scope, doc, win);

    // Fase 2: Paginação sequencial de blocos atômicos para exames de múltiplas páginas
    const rawCandidates = Array.from(scope.querySelectorAll(ATOMIC_BLOCK_SELECTOR)).filter((el) =>
        isElementVisible(el, win) && el.getAttribute('data-pdf-split-container') !== 'true'
    );
    const atomicBlocks = rawCandidates.filter(
        (el, _, arr) => !arr.some((other) => other !== el && el.contains(other))
    );

    const getClinicalItems = () => {
        const searchRoot = reportMain || scope;
        const raw = Array.from(searchRoot.querySelectorAll(CLINICAL_ITEM_SELECTOR)).filter(
            (el) =>
                isElementVisible(el, win) &&
                (!reportBottom || !reportBottom.contains(el)) &&
                el.getAttribute('data-pdf-split-container') !== 'true'
        );
        return raw.filter((el, _, arr) => !arr.some((other) => other !== el && el.contains(other)));
    };

    for (let i = 0; i < atomicBlocks.length; i += 1) {
        const el = atomicBlocks[i];
        const containerTop = container.getBoundingClientRect().top;
        const rect = el.getBoundingClientRect();
        if (rect.height <= 0) continue;

        const top = Math.max(0, rect.top - containerTop);
        const bottom = rect.bottom - containerTop;
        const height = bottom - top;
        const startPage = getPageIndexAtCss(top + 1);
        const pageLimit = getPageBottomCss(startPage) - PAGE_SAFE_MARGIN_PX;
        const nextPageCapacity = getPageHeightCss(startPage + 1) - 8;

        if (bottom > pageLimit && height <= nextPageCapacity) {
            let breakTarget = el;
            let prevIdx = i - 1;
            while (prevIdx >= 0 && isSectionHeaderElement(atomicBlocks[prevIdx])) {
                const prevEl = atomicBlocks[prevIdx];
                const prevTop = Math.max(0, prevEl.getBoundingClientRect().top - containerTop);
                const prevPage = getPageIndexAtCss(prevTop + 1);
                if (prevPage === startPage) {
                    breakTarget = prevEl;
                    prevIdx -= 1;
                } else {
                    break;
                }
            }
            const targetHeight = bottom - (breakTarget.getBoundingClientRect().top - containerTop);
            const desiredNextTop = getPageBottomCss(startPage);
            if (targetHeight <= nextPageCapacity) {
                insertPageSpacerBefore(container, breakTarget, desiredNextTop);
            } else {
                insertPageSpacerBefore(container, el, desiredNextTop);
            }
        }
    }

    // Fase 3: Quando a assinatura/rodapé cair sozinha na última página e houver múltiplos itens clínicos na página anterior,
    // puxa o último item clínico (com seu cabeçalho imediato, se aplicável) para acompanhá-la
    const clinicalItems = getClinicalItems();
    if (reportBottom && isElementVisible(reportBottom, win) && clinicalItems.length > 0) {
        const getStartPage = (el) => {
            const top = Math.max(0, el.getBoundingClientRect().top - container.getBoundingClientRect().top);
            return getPageIndexAtCss(top + 1);
        };
        const getEndPage = (el) => {
            const bottom = Math.max(0, el.getBoundingClientRect().bottom - container.getBoundingClientRect().top - 1.5);
            return getPageIndexAtCss(bottom);
        };

        const bottomPage = getStartPage(reportBottom);
        const lastClinicalItem = clinicalItems[clinicalItems.length - 1];
        const lastClinicalEndPage = getEndPage(lastClinicalItem);

        if (bottomPage > lastClinicalEndPage) {
            const itemsOnLastClinicalPage = clinicalItems.filter(
                (item) => getStartPage(item) === lastClinicalEndPage
            );

            if (itemsOnLastClinicalPage.length >= 2) {
                const pullTarget = resolvePullTargetWithHeaders(
                    lastClinicalItem,
                    reportMain,
                    clinicalItems
                );
                if (pullTarget) {
                    const pullTop = pullTarget.getBoundingClientRect().top;
                    const pullBottom = lastClinicalItem.getBoundingClientRect().bottom;
                    const pullHeight = Math.max(0, pullBottom - pullTop);
                    const bottomHeight = reportBottom.getBoundingClientRect().height;
                    const nextPageCapacity = getPageHeightCss(lastClinicalEndPage + 1) - 8;

                    if (pullHeight + bottomHeight <= nextPageCapacity) {
                        const prevSibling = reportBottom.previousElementSibling;
                        if (
                            prevSibling &&
                            prevSibling.getAttribute &&
                            prevSibling.getAttribute('data-pdf-page-spacer') === 'true'
                        ) {
                            prevSibling.parentNode.removeChild(prevSibling);
                        }
                        insertPageSpacerBefore(
                            container,
                            pullTarget,
                            getPageBottomCss(lastClinicalEndPage)
                        );
                    }
                }
            }
        }
    }

    // Fase 4: Mapeia páginas reais com conteúdo e parâmetros tabulares sem cortar o DOM
    const finalContainerTop = container.getBoundingClientRect().top;
    const finalVisualBottom = getContentVisualBottom(container, reportContainer, win);
    const maxDomContentPage = getPageIndexAtCss(Math.max(0, finalVisualBottom - 1.5)) + 1;
    const expectedPages = Math.max(1, maxDomContentPage);

    const pagesWithClinicalContent = new Set([1]);
    const pagesWithTabularParameters = new Set();

    const finalClinicalItems = getClinicalItems();
    finalClinicalItems.forEach((item) => {
        const rect = item.getBoundingClientRect();
        const top = Math.max(0, rect.top - finalContainerTop);
        const bottom = Math.max(top, rect.bottom - finalContainerTop - 1.5);
        const startP = getPageIndexAtCss(top + 1) + 1;
        const endP = getPageIndexAtCss(bottom) + 1;
        const isStandardTabular =
            typeof item.matches === 'function' && item.matches(STANDARD_TABULAR_ROW_SELECTOR);

        for (let p = startP; p <= Math.min(expectedPages, endP); p += 1) {
            pagesWithClinicalContent.add(p);
            if (isStandardTabular) {
                pagesWithTabularParameters.add(p);
            }
        }
    });

    return {
        expectedPages,
        maxDomContentPage,
        pagesWithClinicalContent,
        pagesWithTabularParameters,
        firstPageCssHeight,
        cssPageHeight
    };
}

/**
 * Monta os textos padronizados do cabeçalho de continuação do PDF individual,
 * exibindo o protocolo sempre sem o prefixo LAB-.
 */
export function buildIndividualContinuationHeaderTexts(selectedExam) {
    const exam = selectedExam || {};
    const code = exam.exameCodigo || '';
    const name = exam.exameNome || '';
    const titulo = `${code} - ${name} (Continuação)`;
    const protocoloDisplay = formatProtocolDisplay(exam.protocolo, '---');
    const pacienteInfo = `Paciente: ${exam.pacienteNome || ''} | RG: ${exam.pacienteRg || '---'} | Protocolo: ${protocoloDisplay} | Data: ${exam.dataAtendimento || ''}`;

    return {
        titulo,
        protocoloDisplay,
        pacienteInfo
    };
}

/**
 * Desenha o cabeçalho de continuação em páginas legítimas (pageNumber >= 2) do PDF individual.
 */
export function drawIndividualPdfContinuationHeader(
    pdf,
    pageNumber,
    selectedExam,
    rootElement,
    options = {}
) {
    if (!pdf || pageNumber < 2) return;

    const examCode = String(selectedExam?.exameCodigo || '').trim().toUpperCase();
    const showTableHeaders =
        options.showTableHeaders !== undefined
            ? Boolean(options.showTableHeaders)
            : (!isCitologiaExam(examCode) && examCode !== 'HEMO' && examCode !== 'URI' && examCode !== 'PAR');

    const { titulo, pacienteInfo } = buildIndividualContinuationHeaderTexts(selectedExam);

    pdf.setPage(pageNumber);

    // Fundo da faixa do título do exame
    pdf.setFillColor(248, 250, 252); // #f8fafc
    pdf.rect(10, 10, 190, 9, 'F');

    // Detalhe azul à esquerda
    pdf.setFillColor(59, 130, 246); // #3b82f6
    pdf.rect(10, 10, 1.5, 9, 'F');

    // Texto do título
    pdf.setFontSize(8);
    pdf.setTextColor(30, 41, 59); // #1e293b
    pdf.setFont('helvetica', 'bold');
    pdf.text(titulo, 14, 14.2);

    // Linha do paciente (protocolo padronizado sem prefixo LAB-)
    pdf.setFontSize(7);
    pdf.setTextColor(100, 116, 139); // #64748b
    pdf.setFont('helvetica', 'normal');
    pdf.text(pacienteInfo, 14, 17.5);

    // Cabeçalho da tabela de parâmetros apenas quando a página contém linhas tabulares padrão
    if (showTableHeaders) {
        pdf.setFontSize(7);
        pdf.setTextColor(51, 65, 85); // #334155
        pdf.setFont('helvetica', 'bold');
        pdf.text('PARÂMETRO', 14, 23);
        pdf.text('RESULTADO', 86, 23);
        pdf.text('VALOR DE REFERÊNCIA', 124, 23);
    }

    // Linha divisória inferior
    pdf.setDrawColor(203, 213, 225); // #cbd5e1
    pdf.setLineWidth(0.3);
    pdf.line(10, 24.5, 200, 24.5);

    // Logo do Laboratório na continuação
    try {
        const logoElement = rootElement?.querySelector?.('.print-logo-img, .hemo-header-logo img');
        if (logoElement && logoElement.complete && logoElement.naturalWidth > 0 && logoElement.naturalHeight > 0) {
            const aspect = logoElement.naturalWidth / logoElement.naturalHeight;
            const h = 6;
            const w = h * aspect;
            pdf.addImage(logoElement, 'PNG', 10, 3, w, h);
        }
    } catch (e) {
        console.warn('Could not add logo to continuation page', e);
    }
}

/**
 * Verifica nos pixels reais do canvas se uma fatia possui conteúdo renderizado (tinta não branca).
 * Garante que páginas com qualquer conteúdo real jamais sejam descartadas.
 */
function canvasSliceHasRenderedInk(ctx, width, startY, endY) {
    const sliceHeight = Math.max(0, Math.floor(endY) - Math.floor(startY));
    if (!ctx || width <= 0 || sliceHeight <= 0) return false;

    const imageData = ctx.getImageData(0, Math.floor(startY), width, sliceHeight).data;
    for (let idx = 0; idx < imageData.length; idx += 4) {
        const r = imageData[idx];
        const g = imageData[idx + 1];
        const b = imageData[idx + 2];
        const a = imageData[idx + 3];
        if (a > 0 && (r < 255 || g < 255 || b < 255)) {
            return true;
        }
    }
    return false;
}

/**
 * Cria o container temporário off-screen com largura exata da área útil A4 (190mm),
 * isolado de bordas/sombras/barras de ação da interface.
 */
export function createIndividualPdfExportContainer(sourceElement) {
    if (!sourceElement) {
        throw new Error('Elemento de origem do laudo não encontrado.');
    }

    const doc = sourceElement.ownerDocument || document;
    const reportSource = sourceElement.querySelector('.hemo-compact-container') || sourceElement;

    const host = doc.createElement('div');
    host.setAttribute('data-laudo-pdf-export-host', 'true');
    host.style.position = 'fixed';
    host.style.left = '-100000px';
    host.style.top = '0';
    host.style.width = `${PDF_INNER_WIDTH_MM}mm`;
    host.style.minWidth = `${PDF_INNER_WIDTH_MM}mm`;
    host.style.maxWidth = `${PDF_INNER_WIDTH_MM}mm`;
    host.style.margin = '0';
    host.style.padding = '0';
    host.style.border = '0';
    host.style.boxShadow = 'none';
    host.style.background = '#ffffff';
    host.style.pointerEvents = 'none';
    host.style.zIndex = '-1';
    host.style.transform = 'none';
    host.style.zoom = '1';
    host.style.boxSizing = 'border-box';
    host.style.overflow = 'visible';

    const clonedReport = reportSource.cloneNode(true);
    clonedReport.classList.add('pdf-export-mode');

    Array.from(clonedReport.querySelectorAll('.no-print, .screen-only, .laudo-view-actions')).forEach((el) => {
        if (el.parentNode) el.parentNode.removeChild(el);
    });

    if (clonedReport.classList.contains('hemo-compact-container')) {
        clonedReport.style.setProperty('min-height', '0px', 'important');
        clonedReport.style.setProperty('height', 'auto', 'important');
        clonedReport.style.setProperty('margin', '0 auto', 'important');
        clonedReport.style.setProperty('padding-top', '0px', 'important');
        clonedReport.style.setProperty('padding-bottom', '2px', 'important');
        clonedReport.style.setProperty('box-shadow', 'none', 'important');
        clonedReport.style.setProperty('border', 'none', 'important');
    }

    host.appendChild(clonedReport);
    doc.body.appendChild(host);

    return {
        host,
        clonedReport,
        cleanup() {
            if (host.parentNode) {
                host.parentNode.removeChild(host);
            }
        }
    };
}

/**
 * Pipeline completo de geração do PDF individual a partir de container temporário 190mm.
 * Não altera o elemento visível na tela e garante limpeza do DOM temporário em qualquer cenário.
 */
export async function generateIndividualLaudoPdf({
    sourceElement,
    selectedExam,
    filename,
    scale = 2,
    imageQuality = 0.98,
    savePdf = true
}) {
    const { host, clonedReport, cleanup } = createIndividualPdfExportContainer(sourceElement);
    const doc = host.ownerDocument || document;
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

    try {
        await waitForPdfContainerReady(host);

        // Se havia uma imagem de assinatura no laudo, não exporte silenciosamente sem ela.
        const signatureImages = Array.from(host.querySelectorAll('.lab-report-signature-image'));
        if (signatureImages.some((img) => !img.complete || !img.naturalWidth || !isElementVisible(img, win))) {
            throw new Error('Não foi possível carregar a imagem da assinatura para o PDF.');
        }

        const examCode = String(selectedExam?.exameCodigo || '').trim().toUpperCase();
        const captureContainer = async () => {
            await nextAnimationFrame(win);
            void host.offsetHeight;
            const hostWidthPx = Math.ceil(host.getBoundingClientRect().width);
            return html2canvas(host, {
                scale,
                useCORS: true,
                allowTaint: false,
                backgroundColor: '#ffffff',
                logging: false,
                scrollX: 0,
                scrollY: 0,
                // Mantém o viewport e as media queries originais.
                width: hostWidthPx > 0 ? hostWidthPx : undefined
            });
        };

        let paginationMeta;
        let fullCanvas;
        let hemoSinglePageScale = null;

        // Apenas o download individual do hemograma: tenta capturar o laudo
        // integral, antes dos espaçadores que podem deslocar blocos para outra folha.
        if (examCode === 'HEMO' && clonedReport.classList.contains('hemo-compact-hemo')) {
            const main = clonedReport.querySelector('.hemo-report-main');
            const bottom = clonedReport.querySelector('.hemo-report-bottom');
            if (main) main.style.flex = '0 0 auto';
            if (bottom) bottom.style.marginTop = '0px';

            const naturalCanvas = await captureContainer();
            if (naturalCanvas.width > 0 && naturalCanvas.height > 0) {
                const naturalHeightMm = naturalCanvas.height / naturalCanvas.width * PDF_INNER_WIDTH_MM;
                const fitScale = Math.min(1, (PDF_FIRST_PAGE_INNER_HEIGHT_MM - 1) / naturalHeightMm);
                if (fitScale >= HEMO_MIN_SINGLE_PAGE_SCALE) {
                    fullCanvas = naturalCanvas;
                    hemoSinglePageScale = fitScale;
                    const metrics = computeHtml2PdfPageMetrics(host.getBoundingClientRect().width, scale);
                    paginationMeta = {
                        expectedPages: 1,
                        maxDomContentPage: 1,
                        pagesWithClinicalContent: new Set([1]),
                        pagesWithTabularParameters: new Set([1]),
                        firstPageCssHeight: metrics.firstPageCssHeight,
                        cssPageHeight: metrics.cssPageHeight
                    };
                }
            }
        }

        // Demais exames e hemogramas extensos mantêm o fluxo original.
        if (!fullCanvas) {
            paginationMeta = prepareIndividualPdfContainerPagination(host, {
                scale,
                innerRatio: PDF_CONTINUATION_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM,
                firstPageRatio: PDF_FIRST_PAGE_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM
            });
            fullCanvas = await captureContainer();
        }

        const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
        if (!fullCtx || !fullCanvas.width || !fullCanvas.height) {
            throw new Error('A captura do laudo retornou um canvas inválido.');
        }
        const firstPageCanvasPx = Math.max(
            1,
            Math.floor(fullCanvas.width * (PDF_FIRST_PAGE_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM))
        );
        const contPageCanvasPx = Math.max(
            1,
            Math.floor(fullCanvas.width * (PDF_CONTINUATION_INNER_HEIGHT_MM / PDF_INNER_WIDTH_MM))
        );

        if (!canvasSliceHasRenderedInk(fullCtx, fullCanvas.width, 0, Math.min(fullCanvas.height, firstPageCanvasPx))) {
            throw new Error('A captura da primeira página do laudo está em branco.');
        }

        const slices = [];
        let cursorY = 0;
        while (cursorY < fullCanvas.height) {
            const pageNumber = slices.length + 1;
            const capacityPx = hemoSinglePageScale !== null
                ? fullCanvas.height
                : (pageNumber === 1 ? firstPageCanvasPx : contPageCanvasPx);
            const endY = Math.min(fullCanvas.height, cursorY + capacityPx);
            slices.push({
                pageNumber,
                startY: cursorY,
                endY,
                marginTopMm: pageNumber === 1 ? PDF_FIRST_PAGE_MARGIN_TOP_MM : PDF_CONTINUATION_MARGIN_TOP_MM
            });
            cursorY = endY;
        }

        // Remove exclusivamente fatias finais 100% em branco (sem nenhum pixel renderizado)
        while (slices.length > 1) {
            const tail = slices[slices.length - 1];
            const hasInk = canvasSliceHasRenderedInk(fullCtx, fullCanvas.width, tail.startY, tail.endY);
            if (hasInk) {
                break;
            }
            slices.pop();
        }

        const pdf = new jsPDF({
            unit: 'mm',
            format: 'a4',
            orientation: 'portrait'
        });

        const pageCanvas = doc.createElement('canvas');
        const pageCtx = pageCanvas.getContext('2d');
        if (!pageCtx) throw new Error('Não foi possível criar o canvas da página.');
        for (let idx = 0; idx < slices.length; idx += 1) {
            const slice = slices[idx];
            const sliceWidth = fullCanvas.width;
            const sliceHeight = Math.max(1, slice.endY - slice.startY);

            pageCanvas.width = sliceWidth;
            pageCanvas.height = sliceHeight;
            pageCtx.fillStyle = '#ffffff';
            pageCtx.fillRect(0, 0, sliceWidth, sliceHeight);
            pageCtx.drawImage(
                fullCanvas,
                0,
                slice.startY,
                sliceWidth,
                sliceHeight,
                0,
                0,
                sliceWidth,
                sliceHeight
            );

            const renderedWidthMm = PDF_INNER_WIDTH_MM * (hemoSinglePageScale ?? 1);
            const renderedHeightMm = (sliceHeight / sliceWidth) * renderedWidthMm;
            const renderedLeftMm = PDF_MARGIN_LEFT_MM + (PDF_INNER_WIDTH_MM - renderedWidthMm) / 2;

            if (idx > 0) {
                pdf.addPage('a4', 'portrait');
            }

            const imgData = pageCanvas.toDataURL('image/jpeg', imageQuality);
            pdf.addImage(
                imgData,
                'JPEG',
                renderedLeftMm,
                slice.marginTopMm,
                renderedWidthMm,
                renderedHeightMm
            );

            if (slice.pageNumber >= 2) {
                const showTableHeaders =
                    !isCitologiaExam(examCode) &&
                    examCode !== 'HEMO' &&
                    examCode !== 'URI' &&
                    examCode !== 'PAR' &&
                    paginationMeta.pagesWithTabularParameters.has(slice.pageNumber);

                drawIndividualPdfContinuationHeader(pdf, slice.pageNumber, selectedExam, host, {
                    showTableHeaders
                });
            }
        }

        if (savePdf && filename) {
            pdf.save(filename);
        }

        return {
            pdf,
            pageCount: slices.length,
            filename,
            paginationMeta
        };
    } finally {
        cleanup();
    }
}
