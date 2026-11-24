// Impressão (janela de impressão / Salvar em PDF) da relação de recursos do RDO (anexo da folha)
// e do relatório mensal EQUIPAMENTOS E MÁQUINAS. Funções puras: recebem os dados e devolvem HTML.
// Nenhuma das duas inclui custos (diária, custo do equipamento).

export const escapeHtml = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const brDate = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const brDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
};
const MONTHS = ['JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO', 'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO'];
export const monthTitle = (ym) => {
  const [y, m] = String(ym || '').split('-');
  return y && m ? `${MONTHS[Number(m) - 1]}/${y}` : ym;
};
const rev = (n) => `REV. ${String(n ?? 0).padStart(2, '0')}`;

// Situação da relação na folha: congelada na finalização, atual (rascunho) ou sem cópia.
export function resourcesStatusText(resources) {
  if (!resources) return 'Relação de recursos não registrada nesta emissão.';
  if (resources.frozen) return `Relação congelada na finalização da folha${resources.frozen_at ? ` em ${brDateTime(resources.frozen_at)}` : ''}.`;
  if (resources.snapshot_missing) {
    return 'Folha finalizada antes do registro da relação de recursos: lista montada com as movimentações atuais. Reabra e finalize a folha para congelar.';
  }
  return 'RASCUNHO: relação atual dos cadastros e movimentações; fica congelada quando a folha for finalizada.';
}

// ---------------------------------------------------------------------------
// Anexo da folha do RDO: relação de funcionários, equipamentos e movimentações do dia
// ---------------------------------------------------------------------------
export function rdoResourcesAnnexHtml({ rdo, date, projectLabel = '', contractNumber = '', emissionTag = '' }) {
  const res = rdo?.resources;
  const folio = rdo?.folio_number || 1;
  const head = `
    <div class="annex-head">
      <div class="annex-title">ANEXO DA FOLHA Nº ${escapeHtml(folio)} — RELAÇÃO DE RECURSOS DO DIA ${escapeHtml(brDate(date))}</div>
      <div class="annex-sub">${escapeHtml(projectLabel)}${contractNumber ? ` · CONTRATO Nº ${escapeHtml(contractNumber)}` : ''}</div>
    </div>`;
  if (!res) {
    return `<div class="annex-sheet">${head}<p class="annex-note">${escapeHtml(resourcesStatusText(null))}</p></div>`;
  }
  const t = res.totals || {};
  const star = (x) => (x.history_incomplete ? ' *' : '');
  const stopped = rdo.day_status === 'PARALISADO';
  const empRows = (res.employees || [])
    .map(
      (e, i) => `<tr><td class="c">${i + 1}</td><td>${escapeHtml(e.name)}${star(e)}</td><td>${escapeHtml(e.role)}</td><td>${escapeHtml(e.company || '—')}</td></tr>`
    )
    .join('');
  const eqRows = (res.equipments || [])
    .map(
      (e, i) =>
        `<tr><td class="c">${i + 1}</td><td class="mono">${escapeHtml(e.code)}${star(e)}</td><td>${escapeHtml(
          [e.name, e.model].filter(Boolean).join(' – ')
        )}</td><td>${escapeHtml(e.category_label)}</td><td>${escapeHtml(e.status_label || '—')}${e.available ? '' : ' (indisponível)'}</td></tr>`
    )
    .join('');
  const byRole = (t.employees_by_role || []).map((r) => `${escapeHtml(r.label)}: ${r.count}`).join(' · ');
  const byCat = (t.equipments_by_category || []).map((r) => `${escapeHtml(r.label)}: ${r.count}`).join(' · ');
  const movRows = (res.movements || [])
    .map(
      (m) =>
        `<tr><td>${m.resource_type === 'EMPLOYEE' ? 'Funcionário' : 'Equipamento'}</td><td>${escapeHtml(m.resource_label)}</td><td>${escapeHtml(m.text)}</td><td>${escapeHtml(
          m.notes || ''
        )}</td></tr>`
    )
    .join('');
  const incomplete = (res.history_incomplete_count || 0) > 0;
  return `
    <div class="annex-sheet">
      ${head}
      <p class="annex-note">${escapeHtml(resourcesStatusText(res))}${stopped ? ' Dia PARALISADO: a folha registra 0 em atividade; a relação mostra quem estava alocado na obra.' : ''}</p>

      <div class="annex-section">FUNCIONÁRIOS (${t.employees || 0})</div>
      ${
        empRows
          ? `<table class="annex-table"><thead><tr><th class="c">Nº</th><th>NOME</th><th>FUNÇÃO</th><th>EMPRESA</th></tr></thead><tbody>${empRows}</tbody></table>
             <div class="annex-total">Por função: ${byRole} · <strong>Total geral: ${t.employees || 0}</strong></div>`
          : '<p class="annex-empty">Nenhum funcionário alocado na obra nesta data.</p>'
      }

      <div class="annex-section">EQUIPAMENTOS E MÁQUINAS (${t.equipments || 0})</div>
      ${
        eqRows
          ? `<table class="annex-table"><thead><tr><th class="c">Nº</th><th>CÓDIGO/TAG</th><th>DESCRIÇÃO</th><th>CATEGORIA</th><th>SITUAÇÃO NO DIA</th></tr></thead><tbody>${eqRows}</tbody></table>
             <div class="annex-total">Por categoria: ${byCat} · <strong>Total geral: ${t.equipments || 0}</strong> (${t.equipments_available || 0} disponíveis, ${
               t.equipments_unavailable || 0
             } em manutenção/indisponíveis)</div>`
          : '<p class="annex-empty">Nenhum equipamento alocado na obra nesta data.</p>'
      }

      <div class="annex-section">MOVIMENTAÇÕES DO DIA</div>
      ${
        movRows
          ? `<table class="annex-table"><thead><tr><th>RECURSO</th><th>IDENTIFICAÇÃO</th><th>MOVIMENTAÇÃO</th><th>OBSERVAÇÃO</th></tr></thead><tbody>${movRows}</tbody></table>`
          : '<p class="annex-empty">Nenhuma movimentação registrada neste dia.</p>'
      }
      ${incomplete ? '<p class="annex-foot">* Sem data de entrada/mobilização registrada (histórico incompleto).</p>' : ''}
      <div class="annex-foot right">ANEXO DA FOLHA ${escapeHtml(folio)}${emissionTag ? ` - ${escapeHtml(emissionTag)}` : ''}</div>
    </div>`;
}

export const ANNEX_CSS = `
  .annex-sheet { width: 194mm; margin: 0 auto 12px; background: #fff; padding: 6mm; font-family: Arial, Helvetica, sans-serif; font-size: 9px; color: #000; }
  .annex-head { border: 1px solid #000; padding: 4px 6px; margin-bottom: 4px; }
  .annex-title { font-weight: bold; font-size: 11px; }
  .annex-sub { font-size: 9px; margin-top: 2px; }
  .annex-note { font-size: 8px; font-style: italic; margin: 3px 0 6px; }
  .annex-section { background: #e5e7eb; border: 1px solid #000; font-weight: bold; padding: 2px 5px; margin-top: 6px; }
  .annex-table { width: 100%; border-collapse: collapse; margin-top: -1px; }
  .annex-table th, .annex-table td { border: 1px solid #000; padding: 2px 4px; text-align: left; vertical-align: top; font-size: 9px; font-family: Arial, Helvetica, sans-serif; }
  .annex-table th { font-size: 8px; background: #f3f4f6; }
  .annex-table thead { display: table-header-group; }
  .annex-table tr { page-break-inside: avoid; break-inside: avoid; }
  .annex-table .c { text-align: center; width: 22px; }
  .annex-table .mono { font-family: monospace; white-space: nowrap; }
  .annex-total { font-size: 8.5px; margin-top: 2px; }
  .annex-empty { font-size: 9px; padding: 4px; border: 1px solid #000; margin-top: -1px; }
  .annex-foot { font-size: 7.5px; margin-top: 4px; font-style: italic; }
  .annex-foot.right { text-align: right; }
  @media print {
    .annex-sheet { page-break-before: always; break-before: page; margin: 0 auto; box-shadow: none; padding: 0; }
  }
`;

// ---------------------------------------------------------------------------
// Relatório mensal EQUIPAMENTOS E MÁQUINAS
// ---------------------------------------------------------------------------
export const ROWS_PER_PAGE = 28;

const cellYes = (v, mark) => (v === null || v === undefined ? '—' : v ? mark : '');

// Divide as linhas em páginas (o cabeçalho da tabela se repete em cada página).
export function paginateRows(rows, perPage = ROWS_PER_PAGE) {
  const pages = [];
  for (let i = 0; i < rows.length; i += perPage) pages.push(rows.slice(i, i + perPage));
  return pages.length ? pages : [[]];
}

function bannerHtml(settings = {}, origin = '') {
  const mode = settings.banner_mode || 'TEXT';
  const img = settings.banner_image_url || '';
  const showImg = (mode === 'IMAGE' || mode === 'BOTH') && img;
  const showTxt = mode === 'TEXT' || mode === 'BOTH' || !img;
  const url = img && !img.startsWith('data:') && !img.startsWith('http') ? `${origin}${img.startsWith('/') ? '' : '/'}${img}` : img;
  const text = escapeHtml(settings.banner_text || '').replace(/\n/g, '<br/>');
  return `${showImg ? `<img src="${escapeHtml(url)}" class="eqr-banner-img" alt="Banner" />` : ''}${showTxt && text ? `<div class="eqr-banner-text">${text}</div>` : ''}`;
}

// data = { report, settings, project, closure, preview }
export function equipmentReportHtml(data, { origin = '' } = {}) {
  const report = data.report || { rows: [] };
  const settings = data.settings || {};
  const project = data.project || report.project || {};
  const closure = data.closure;
  const pages = paginateRows(report.rows || []);
  const emission = data.preview || !closure ? 'PRÉVIA — MÊS NÃO FECHADO' : `EMISSÃO ${rev(closure.revision)}${closure.status === 'SUPERSEDED' ? ' (SUBSTITUÍDA)' : ''}`;
  const notes = (report.rows || []).filter((r) => (r.notes || []).length);
  const incomplete = (report.rows || []).some((r) => r.incomplete);
  let n = 0;
  const body = pages
    .map((rows, pIdx) => {
      const isLast = pIdx === pages.length - 1;
      const trs = rows
        .map((r) => {
          n++;
          return `<tr>
            <td class="code">${escapeHtml(r.code)}${r.incomplete ? ' *' : ''}</td>
            <td>${escapeHtml(r.description)}</td>
            <td class="c">${cellYes(r.anterior, 'SIM')}</td>
            <td class="c">${cellYes(r.atual, 'SIM')}</td>
            <td class="c">${r.mobilizado ? 'X' : ''}</td>
            <td class="c">${r.desmobilizado ? 'X' : ''}</td>
          </tr>`;
        })
        .join('');
      const empty = !(report.rows || []).length ? '<tr><td colspan="6" class="c empty">Nenhum equipamento alocado na obra neste mês.</td></tr>' : '';
      return `
      <div class="eqr-sheet">
        <div class="eqr-banner">${bannerHtml(settings, origin)}</div>
        <div class="eqr-ident">
          <div><span>OBRA</span>${escapeHtml([project.code, project.name].filter(Boolean).join(' - '))}</div>
          <div><span>CONTRATO Nº</span>${escapeHtml(settings.contract_number || '')}</div>
          <div><span>EMPRESA</span>${escapeHtml(settings.contractor_company || '')}</div>
          <div><span>MÊS DE REFERÊNCIA</span>${escapeHtml(monthTitle(report.month))}</div>
        </div>
        ${data.preview || !closure ? '<div class="eqr-preview">PRÉVIA — o relatório oficial sai no Fechamento do mês</div>' : ''}
        ${incomplete && pIdx === 0 ? '<div class="eqr-warn">Atenção: há equipamento sem data de mobilização registrada (histórico incompleto), marcado com *. As colunas de período desse equipamento ficam com "—".</div>' : ''}
        <div class="eqr-title">EQUIPAMENTOS E MÁQUINAS</div>
        <table class="eqr-table">
          <thead>
            <tr>
              <th rowspan="2" class="code">CÓDIGO</th>
              <th rowspan="2">DESCRIÇÃO</th>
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
                       .map((r) => `<li><strong>${escapeHtml(r.code)}</strong>: ${r.notes.map(escapeHtml).join(' · ')}</li>`)
                       .join('')}</ul></div>`
                   : ''
               }`
            : ''
        }
        <div class="eqr-footer">EQUIPAMENTOS E MÁQUINAS · ${escapeHtml(monthTitle(report.month))} · ${escapeHtml(emission)} · PÁGINA ${pIdx + 1} DE ${pages.length}</div>
      </div>`;
    })
    .join('');

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>Equipamentos e Máquinas — ${escapeHtml(monthTitle(report.month))}</title>
<style>
  @page { size: A4 portrait; margin: 8mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 0; background: #f8fafc; font-size: 9.5px; }
  .toolbar { background: #0f172a; color: #fff; padding: 10px 20px; display: flex; justify-content: space-between; align-items: center; }
  .toolbar button { background: #f59e0b; border: 0; padding: 6px 12px; font-weight: bold; border-radius: 6px; cursor: pointer; }
  .eqr-sheet { width: 194mm; min-height: 277mm; margin: 12px auto; background: #fff; padding: 6mm; position: relative; display: flex; flex-direction: column; }
  .eqr-banner { text-align: center; margin-bottom: 4px; }
  .eqr-banner-img { max-height: 22mm; max-width: 100%; }
  .eqr-banner-text { font-weight: bold; font-size: 11px; }
  .eqr-ident { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; }
  .eqr-ident div { padding: 2px 5px; border: 0.5px solid #000; font-weight: bold; font-size: 9px; }
  .eqr-ident span { display: block; font-size: 7px; font-weight: normal; }
  .eqr-preview { margin-top: 4px; padding: 3px; border: 1px dashed #b45309; color: #b45309; text-align: center; font-weight: bold; }
  .eqr-warn { margin-top: 4px; padding: 3px 5px; border: 1px solid #b45309; background: #fffbeb; font-size: 8.5px; }
  .eqr-title { margin: 8px 0 4px; text-align: center; font-weight: bold; font-size: 13px; letter-spacing: 0.5px; }
  .eqr-table { width: 100%; border-collapse: collapse; }
  .eqr-table th, .eqr-table td { border: 1px solid #000; padding: 3px 4px; vertical-align: middle; font-size: 9.5px; }
  .eqr-table th { background: #e5e7eb; font-size: 8.5px; text-align: center; }
  .eqr-table thead { display: table-header-group; }
  .eqr-table tr { page-break-inside: avoid; break-inside: avoid; }
  .eqr-table .code { width: 24mm; font-family: monospace; white-space: nowrap; }
  .eqr-table .q { width: 22mm; }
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
    <div><strong>AXIS OBRA • Equipamentos e Máquinas</strong> <span style="margin-left: 10px; font-size: 11px; opacity: 0.8;">${escapeHtml(emission)} · ${n} equipamento(s)</span></div>
    <button onclick="window.print()">Imprimir / Salvar em PDF</button>
  </div>
  ${body}
</body>
</html>`;
}
