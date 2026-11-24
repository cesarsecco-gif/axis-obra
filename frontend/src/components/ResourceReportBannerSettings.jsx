import React, { useEffect, useState } from 'react';
import { Upload, Save, Type, Bold, Italic, Underline, AlignLeft, AlignCenter, AlignRight, Truck, Users } from 'lucide-react';
import { apiRequest } from '../api';
import { bannerHtml, normalizeBanner } from '../lib/resourceReports';

// Configurações › Banner e Layout: banner próprio de cada relatório mensal dos módulos
// Equipamentos (EQUIPAMENTOS E MÁQUINAS) e Funcionários (FUNCIONÁRIOS). Sem banner próprio, o
// relatório usa o banner padrão (o mesmo do RDO e do relatório fotográfico).
const KINDS = [
  { key: 'EQUIPMENT', label: 'Equipamentos e Máquinas', icon: Truck, sample: 'RELATÓRIO MENSAL DE EQUIPAMENTOS E MÁQUINAS' },
  { key: 'EMPLOYEE', label: 'Funcionários', icon: Users, sample: 'RELATÓRIO MENSAL DE FUNCIONÁRIOS' }
];

const fromSaved = (saved, settings, sample) => {
  const base = normalizeBanner(null, settings);
  if (!saved) {
    // Primeira vez: começa do banner padrão, com a 2ª linha trocada pelo nome do relatório.
    const firstLine = String(base.text || '').split('\n')[0];
    return { ...base, use_default: true, text: [firstLine, sample].filter(Boolean).join('\n'), image_base64: '' };
  }
  return { ...base, ...saved, use_default: saved.use_default !== false, image_base64: '' };
};

export default function ResourceReportBannerSettings({ settings = {}, canEdit = true, onSaved }) {
  const [kind, setKind] = useState('EQUIPMENT');
  const cfg = KINDS.find((k) => k.key === kind);
  const saved = (settings.resource_report_banners || {})[kind];
  const [form, setForm] = useState(() => fromSaved(saved, settings, cfg.sample));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setForm(fromSaved((settings.resource_report_banners || {})[kind], settings, KINDS.find((k) => k.key === kind).sample));
    setMessage('');
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, settings.resource_report_banners]);

  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));
  const effective = form.use_default ? normalizeBanner(null, settings) : { ...form, image_url: form.image_base64 || form.image_url };

  const save = async () => {
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const body = {
        use_default: form.use_default,
        mode: form.mode,
        image_url: form.image_url,
        text: form.text,
        text_align: form.text_align,
        font_size: form.font_size,
        bold: form.bold ? 1 : 0,
        italic: form.italic ? 1 : 0,
        underline: form.underline ? 1 : 0,
        color: form.color
      };
      if (form.image_base64) body.image_base64 = form.image_base64;
      const res = await apiRequest(`/api/report-settings/resource-banner/${kind}`, { method: 'PUT', body: JSON.stringify(body) });
      if (onSaved) onSaved(res.resource_report_banners);
      setMessage(`Banner do relatório ${cfg.label} salvo.`);
    } catch (err) {
      setError(err.message || 'Erro ao salvar o banner.');
    } finally {
      setSaving(false);
    }
  };

  const toggle = (key) => set({ [key]: form[key] ? 0 : 1 });
  const btn = (on) => `p-1.5 rounded ${on ? 'bg-slate-900 text-amber-400' : 'hover:bg-slate-200 text-slate-700'}`;

  return (
    <section className="space-y-4" aria-label="Banner dos relatórios de Equipamentos e Funcionários">
      <div>
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Banner dos relatórios mensais de Equipamentos e Funcionários</h3>
        <p className="text-[11px] text-slate-500 mt-1">
          Cada relatório pode usar o banner padrão (o mesmo do RDO e do relatório fotográfico) ou ter um banner próprio.
        </p>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist">
        {KINDS.map((k) => {
          const Icon = k.icon;
          return (
            <button
              key={k.key}
              type="button"
              role="tab"
              aria-selected={kind === k.key}
              onClick={() => setKind(k.key)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border transition ${
                kind === k.key ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {k.label}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <fieldset className="space-y-3" disabled={!canEdit}>
          <div className="flex flex-col gap-1.5 text-xs">
            <label className="inline-flex items-center gap-2 font-semibold text-slate-800">
              <input type="radio" name={`banner-src-${kind}`} checked={form.use_default} onChange={() => set({ use_default: true })} />
              Usar o banner padrão (RDO e relatório fotográfico)
            </label>
            <label className="inline-flex items-center gap-2 font-semibold text-slate-800">
              <input type="radio" name={`banner-src-${kind}`} checked={!form.use_default} onChange={() => set({ use_default: false })} />
              Banner próprio deste relatório
            </label>
          </div>

          {!form.use_default && (
            <>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'TEXT', label: 'Texto' },
                  { id: 'IMAGE', label: 'Imagem' },
                  { id: 'BOTH', label: 'Imagem + texto' }
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => set({ mode: m.id })}
                    className={`px-3 py-2 rounded-lg text-xs font-bold border transition ${
                      form.mode === m.id ? 'bg-amber-500 text-slate-950 border-amber-500' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {(form.mode === 'IMAGE' || form.mode === 'BOTH') && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="cursor-pointer inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold">
                      <Upload className="w-4 h-4 text-amber-400" /> Selecionar imagem
                      <input
                        type="file"
                        accept="image/*"
                        aria-label="Imagem do banner"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = () => set({ image_base64: reader.result });
                          reader.readAsDataURL(file);
                        }}
                      />
                    </label>
                    {(form.image_base64 || form.image_url) && (
                      <div className="flex items-center gap-2 bg-white p-1.5 rounded-lg border border-slate-200">
                        <img src={form.image_base64 || form.image_url} alt="Banner" className="h-10 object-contain" />
                        <button type="button" onClick={() => set({ image_url: '', image_base64: '' })} className="text-xs text-rose-600 hover:underline font-semibold px-1">
                          Remover
                        </button>
                      </div>
                    )}
                  </div>
                  <input
                    type="text"
                    value={form.image_url || ''}
                    onChange={(e) => set({ image_url: e.target.value, image_base64: '' })}
                    placeholder="Ou informe o caminho: /uploads/meu-banner.png ou https://..."
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"
                    aria-label="Caminho da imagem"
                  />
                </div>
              )}

              {(form.mode === 'TEXT' || form.mode === 'BOTH') && (
                <div className="space-y-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-100 p-2 rounded-t-xl border border-b-0 border-slate-300">
                    <div className="flex items-center gap-1">
                      <span className="text-[11px] font-bold text-slate-600 px-1.5 flex items-center gap-1">
                        <Type className="w-3.5 h-3.5" />
                      </span>
                      <button type="button" onClick={() => toggle('bold')} className={btn(form.bold)} title="Negrito">
                        <Bold className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" onClick={() => toggle('italic')} className={btn(form.italic)} title="Itálico">
                        <Italic className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" onClick={() => toggle('underline')} className={btn(form.underline)} title="Sublinhado">
                        <Underline className="w-3.5 h-3.5" />
                      </button>
                      <div className="h-4 w-px bg-slate-300 mx-1" />
                      {[
                        ['LEFT', AlignLeft, 'Alinhar à esquerda'],
                        ['CENTER', AlignCenter, 'Centralizar'],
                        ['RIGHT', AlignRight, 'Alinhar à direita']
                      ].map(([al, Icon, title]) => (
                        <button key={al} type="button" onClick={() => set({ text_align: al })} className={btn((form.text_align || 'CENTER') === al)} title={title}>
                          <Icon className="w-3.5 h-3.5" />
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={form.font_size || 'MEDIUM'}
                        onChange={(e) => set({ font_size: e.target.value })}
                        className="px-2 py-1 rounded border border-slate-300 bg-white text-[11px] font-bold text-slate-700"
                        aria-label="Tamanho da fonte"
                      >
                        <option value="SMALL">Fonte pequena</option>
                        <option value="MEDIUM">Fonte média</option>
                        <option value="LARGE">Fonte grande</option>
                      </select>
                      <input
                        type="color"
                        value={form.color || '#0f172a'}
                        onChange={(e) => set({ color: e.target.value })}
                        className="w-6 h-6 rounded border border-slate-300 cursor-pointer"
                        title="Cor do texto"
                      />
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={form.text || ''}
                    onChange={(e) => set({ text: e.target.value })}
                    aria-label="Texto do banner"
                    className="w-full px-3 py-2 rounded-b-xl border border-slate-300 text-xs"
                  />
                </div>
              )}
            </>
          )}
        </fieldset>

        <div className="space-y-2">
          <span className="text-xs font-bold text-slate-800 block">Prévia do topo do relatório {cfg.label}</span>
          <div className="p-3 bg-white rounded-lg border border-slate-300 shadow-xs">
            <div
              className="text-center [&_img]:max-h-16 [&_img]:max-w-full [&_img]:mx-auto"
              data-testid="banner-preview"
              // O HTML vem de bannerHtml, que escapa o texto digitado.
              dangerouslySetInnerHTML={{ __html: bannerHtml(effective) || '<span style="color:#94a3b8;font-size:11px">Sem banner</span>' }}
            />
            <div className="mt-2 pt-2 border-t border-slate-300 text-center text-[11px] font-bold tracking-wide">
              {kind === 'EQUIPMENT' ? 'EQUIPAMENTOS E MÁQUINAS' : 'FUNCIONÁRIOS'}
            </div>
          </div>
          {message && <p className="text-[11px] text-emerald-700 font-semibold">{message}</p>}
          {error && <p className="text-[11px] text-rose-700 font-semibold">{error}</p>}
          {canEdit && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-sm disabled:opacity-50"
              >
                <Save className="w-4 h-4" /> {saving ? 'Salvando...' : `Salvar banner de ${cfg.label}`}
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
