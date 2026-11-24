// Impressão (janela de impressão / Salvar em PDF) dos relatórios mensais dos módulos
// Equipamentos (EQUIPAMENTOS E MÁQUINAS) e Funcionários (FUNCIONÁRIOS). Funções puras: recebem os
// dados e devolvem HTML. Nenhum dos dois inclui custos (diária, custo do equipamento).

export const escapeHtml = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const brDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const MONTHS = ['JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO', 'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO'];
export const monthTitle = (ym) => {
  const [y, m] = String(ym || '').split('-');
  return y && m ? `${MONTHS[Number(m) - 1]}/${y}` : ym;
};

// ---------------------------------------------------------------------------
// Relatórios mensais EQUIPAMENTOS E MÁQUINAS e FUNCIONÁRIOS
// ---------------------------------------------------------------------------
export const ROWS_PER_PAGE = 28;

const cellYes = (v, mark) => (v === null || v === undefined ? '—' : v ? mark : '');

// Divide as linhas em páginas (o cabeçalho da tabela se repete em cada página).
export function paginateRows(rows, perPage = ROWS_PER_PAGE) {
  const pages = [];
  for (let i = 0; i < rows.length; i += perPage) pages.push(rows.slice(i, i + perPage));
  return pages.length ? pages : [[]];
}

// Banner do relatório: o próprio do relatório (Configurações › Banner e Layout) ou o padrão.
// Aceita o banner já resolvido pelo servidor ({ mode, image_url, text, text_align, font_size, bold,
// italic, underline, color }) ou, sem ele, os campos banner_* das configurações gerais.
export function normalizeBanner(banner, settings = {}) {
  if (banner) return banner;
  return {
    mode: settings.banner_mode || 'TEXT',
    image_url: settings.banner_image_url || '',
    text: settings.banner_text || '',
    text_align: settings.banner_text_align || 'CENTER',
    font_size: settings.banner_font_size || 'MEDIUM',
    bold: settings.banner_bold === undefined ? 1 : settings.banner_bold,
    italic: settings.banner_italic || 0,
    underline: settings.banner_underline || 0,
    color: settings.banner_color || '#0f172a'
  };
}

const FONT_PX = { SMALL: 10, MEDIUM: 12, LARGE: 15 };
const ALIGN = { LEFT: 'left', CENTER: 'center', RIGHT: 'right' };

export function bannerHtml(banner, origin = '') {
  const b = banner || {};
  const mode = b.mode || 'TEXT';
  const img = b.image_url || '';
  const showImg = (mode === 'IMAGE' || mode === 'BOTH') && img;
  const showTxt = mode === 'TEXT' || mode === 'BOTH' || !img;
  const url = img && !img.startsWith('data:') && !img.startsWith('http') ? `${origin}${img.startsWith('/') ? '' : '/'}${img}` : img;
  const text = escapeHtml(b.text || '').replace(/\n/g, '<br/>');
  const color = /^#[0-9a-fA-F]{6}$/.test(String(b.color || '')) ? b.color : '#0f172a';
  const style = [
    `text-align:${ALIGN[b.text_align] || 'center'}`,
    `font-size:${FONT_PX[b.font_size] || FONT_PX.MEDIUM}px`,
    `font-weight:${Number(b.bold) ? 700 : 400}`,
    `font-style:${Number(b.italic) ? 'italic' : 'normal'}`,
    `text-decoration:${Number(b.underline) ? 'underline' : 'none'}`,
    `color:${color}`
  ].join(';');
  return `${showImg ? `<img src="${escapeHtml(url)}" class="eqr-banner-img" alt="Banner" />` : ''}${
    showTxt && text ? `<div class="eqr-banner-text" style="${style}">${text}</div>` : ''
  }`;
}

// Configuração de cada relatório: título, colunas de identificação e textos.
export const REPORT_KINDS = {
  EQUIPMENT: {
    title: 'EQUIPAMENTOS E MÁQUINAS',
    unit: 'equipamento(s)',
    empty: 'Nenhum equipamento alocado na obra neste mês.',
    warn: 'Atenção: há equipamento sem data de mobilização registrada (histórico incompleto), marcado com *. As colunas de período desse equipamento ficam com "—".',
    cols: [
      { label: 'CÓDIGO', cls: 'code', cell: (r) => `${escapeHtml(r.code)}${r.incomplete ? ' *' : ''}` },
      { label: 'DESCRIÇÃO', cell: (r) => escapeHtml(r.description) }
    ],
    noteKey: (r) => r.code
  },
  EMPLOYEE: {
    title: 'FUNCIONÁRIOS',
    unit: 'funcionário(s)',
    empty: 'Nenhum funcionário alocado na obra neste mês.',
    warn: 'Atenção: há funcionário sem data de entrada registrada (histórico incompleto), marcado com *. As colunas de período desse funcionário ficam com "—".',
    cols: [
      { label: 'MATRÍCULA', cls: 'code', cell: (r) => escapeHtml(r.code || '—') },
      { label: 'NOME', cell: (r) => `${escapeHtml(r.name)}${r.incomplete ? ' *' : ''}` },
      { label: 'FUNÇÃO', cls: 'role', cell: (r) => escapeHtml(r.role) },
      { label: 'EMPRESA', cls: 'role', cell: (r) => escapeHtml(r.company) }
    ],
    noteKey: (r) => r.name
  }
};

// data = { report, settings, project }; kind = 'EQUIPMENT' | 'EMPLOYEE'
export function resourceReportHtml(data, { kind = 'EQUIPMENT', origin = '' } = {}) {
  const cfg = REPORT_KINDS[kind] || REPORT_KINDS.EQUIPMENT;
  const report = data.report || { rows: [] };
  const settings = data.settings || {};
  const project = data.project || report.project || {};
  const pages = paginateRows(report.rows || []);
  const notes = (report.rows || []).filter((r) => (r.notes || []).length);
  const incomplete = (report.rows || []).some((r) => r.incomplete);
  // Relatório consolidado da obra principal: coluna com a sub-obra de cada recurso
  const cols = report.consolidated
    ? [...cfg.cols, { label: 'SUB-OBRA', cell: (r) => escapeHtml(r.sub_obra || '') }]
    : cfg.cols;
  const totalCols = cols.length + 4;
  let n = 0;
  const body = pages
    .map((rows, pIdx) => {
      const isLast = pIdx === pages.length - 1;
      const trs = rows
        .map((r) => {
          n++;
          return `<tr>
            ${cols.map((c) => `<td${c.cls ? ` class="${c.cls}"` : ''}>${c.cell(r)}</td>`).join('')}
            <td class="c">${cellYes(r.anterior, 'SIM')}</td>
            <td class="c">${cellYes(r.atual, 'SIM')}</td>
            <td class="c">${r.mobilizado ? 'X' : ''}</td>
            <td class="c">${r.desmobilizado ? 'X' : ''}</td>
          </tr>`;
        })
        .join('');
      const empty = !(report.rows || []).length ? `<tr><td colspan="${totalCols}" class="c empty">${cfg.empty}</td></tr>` : '';
      return `
      <div class="eqr-sheet">
        <div class="eqr-banner">${bannerHtml(normalizeBanner(data.banner, settings), origin)}</div>
        <div class="eqr-ident">
          <div><span>OBRA</span>${escapeHtml([project.code, project.name].filter(Boolean).join(' - '))}${
            report.consolidated ? escapeHtml(` (consolidado: ${(report.sub_obras || []).join(', ')})`) : ''
          }</div>
          <div><span>CONTRATO Nº</span>${escapeHtml(settings.contract_number || '')}</div>
          <div><span>EMPRESA</span>${escapeHtml(settings.contractor_company || '')}</div>
          <div><span>MÊS DE REFERÊNCIA</span>${escapeHtml(monthTitle(report.month))}</div>
        </div>
        ${incomplete && pIdx === 0 ? `<div class="eqr-warn">${cfg.warn}</div>` : ''}
        <div class="eqr-title">${cfg.title}</div>
        <table class="eqr-table">
          <thead>
            <tr>
              ${cols.map((c) => `<th rowspan="2"${c.cls ? ` class="${c.cls}"` : ''}>${c.label}</th>`).join('')}
              <th colspan="4">QUANTIDADES</th>
            </tr>
            <tr>
              <th class="q">PERÍODO ANTERIOR</th>
              <th class="q">PERÍODO ATUAL</th>
              <th class="q">MOBILIZADO</th>
              <th class="q">DESMOBILIZADO</th>
            </tr>
          </thead>
          <tbody>${trs}${empty}</tbody>
        </table>
        ${
          isLast
            ? `<div class="eqr-legend">${escapeHtml(report.rule || '')}</div>
               ${
                 notes.length
                   ? `<div class="eqr-notes"><strong>Observações:</strong><ul>${notes
                       .map((r) => `<li><strong>${escapeHtml(cfg.noteKey(r))}</strong>: ${r.notes.map(escapeHtml).join(' · ')}</li>`)
                       .join('')}</ul></div>`
                   : ''
               }`
            : ''
        }
        <div class="eqr-footer">${cfg.title} · ${escapeHtml(monthTitle(report.month))} · GERADO EM ${escapeHtml(brDate(report.generated_at))} · PÁGINA ${pIdx + 1} DE ${pages.length}</div>
      </div>`;
    })
    .join('');

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>${cfg.title} — ${escapeHtml(monthTitle(report.month))}</title>
<style>
  @page { size: A4 portrait; margin: 8mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 0; background: #f8fafc; font-size: 9.5px; }
  .toolbar { background: #0f172a; color: #fff; padding: 10px 20px; display: flex; justify-content: space-between; align-items: center; }
  .toolbar button { background: #f59e0b; border: 0; padding: 6px 12px; font-weight: bold; border-radius: 6px; cursor: pointer; }
  .eqr-sheet { width: 194mm; min-height: 277mm; margin: 12px auto; background: #fff; padding: 6mm; position: relative; display: flex; flex-direction: column; }
  .eqr-banner { text-align: center; margin-bottom: 4px; }
  .eqr-banner-img { max-height: 22mm; max-width: 100%; }
  .eqr-banner-text { white-space: normal; line-height: 1.25; }
  .eqr-ident { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; }
  .eqr-ident div { padding: 2px 5px; border: 0.5px solid #000; font-weight: bold; font-size: 9px; }
  .eqr-ident span { display: block; font-size: 7px; font-weight: normal; }
  .eqr-warn { margin-top: 4px; padding: 3px 5px; border: 1px solid #b45309; background: #fffbeb; font-size: 8.5px; }
  .eqr-title { margin: 8px 0 4px; text-align: center; font-weight: bold; font-size: 13px; letter-spacing: 0.5px; }
  .eqr-table { width: 100%; border-collapse: collapse; }
  .eqr-table th, .eqr-table td { border: 1px solid #000; padding: 3px 4px; vertical-align: middle; font-size: 9.5px; }
  .eqr-table th { background: #e5e7eb; font-size: 8.5px; text-align: center; }
  .eqr-table thead { display: table-header-group; }
  .eqr-table tr { page-break-inside: avoid; break-inside: avoid; }
  .eqr-table .code { width: 24mm; font-family: monospace; white-space: nowrap; }
  .eqr-table .q { width: 22mm; }
  .eqr-table .role { width: 30mm; }
  .eqr-table .c { text-align: center; font-weight: bold; }
  .eqr-table .empty { font-weight: normal; font-style: italic; padding: 8px; }
  .eqr-legend { margin-top: 6px; font-size: 7.5px; font-style: italic; }
  .eqr-notes { margin-top: 4px; font-size: 8px; }
  .eqr-notes ul { margin: 2px 0 0 14px; padding: 0; }
  .eqr-footer { margin-top: auto; padding-top: 6px; text-align: right; font-size: 7.5px; font-style: italic; color: #333; }
  @media print {
    .no-print { display: none !important; }
    body { background: #fff; }
    .eqr-sheet { margin: 0 auto; box-shadow: none; padding: 0; min-height: 277mm; page-break-after: always; break-after: page; }
    .eqr-sheet:last-child { page-break-after: auto; break-after: auto; }
  }
</style>
</head>
<body>
  <div class="toolbar no-print">
    <div><strong>AXIS OBRA • ${cfg.title}</strong> <span style="margin-left: 10px; font-size: 11px; opacity: 0.8;">${escapeHtml(monthTitle(report.month))} · ${n} ${cfg.unit}</span></div>
    <button onclick="window.print()">Imprimir / Salvar em PDF</button>
  </div>
  ${body}
</body>
</html>`;
}

export const equipmentReportHtml = (data, opts = {}) => resourceReportHtml(data, { ...opts, kind: 'EQUIPMENT' });
export const employeeReportHtml = (data, opts = {}) => resourceReportHtml(data, { ...opts, kind: 'EMPLOYEE' });
