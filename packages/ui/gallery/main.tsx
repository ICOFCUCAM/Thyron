import { resolveLocale } from '@thyron/web-core';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/styles.css';
import { Select, Switch, ThyronProvider, ToastProvider, useI18n } from '../src/index.js';
import './gallery.css';
import { EXAMPLE_ENVIRONMENTS, EXAMPLE_PACKS } from './examples.js';
import ar from './messages/ar.json' with { type: 'json' };
import en from './messages/en.json' with { type: 'json' };
import fr from './messages/fr.json' with { type: 'json' };
import { ChartsShowcase } from './ChartsShowcase.js';
import { Showcase } from './Showcase.js';

const catalogues = { en, fr, ar };

function Toolbar(props: {
  env: string; setEnv: (v: string) => void; lang: string; setLang: (v: string) => void;
  theme: string; setTheme: (v: string) => void; contrast: boolean; setContrast: (v: boolean) => void;
  density: string; setDensity: (v: string) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <div className="gallery-toolbar">
      <Select label={t('gallery.environment')} value={props.env} onChange={(e) => props.setEnv(e.target.value)}
        options={Object.entries(EXAMPLE_ENVIRONMENTS).map(([k, v]) => ({ value: k, label: `${v.timeZones[0]} · ${v.currency}` }))} />
      <Select label={t('gallery.language')} value={props.lang} onChange={(e) => props.setLang(e.target.value)}
        options={locale.languages.map((l) => ({ value: l.code, label: l.name }))} />
      <Select label={t('gallery.theme')} value={props.theme} onChange={(e) => props.setTheme(e.target.value)}
        options={[{ value: 'light', label: t('gallery.theme.light') }, { value: 'dark', label: t('gallery.theme.dark') }]} />
      <Select label={t('gallery.density')} value={props.density} onChange={(e) => props.setDensity(e.target.value)}
        options={[{ value: 'comfortable', label: t('gallery.density.comfortable') }, { value: 'compact', label: t('gallery.density.compact') }]} />
      <Switch label={t('gallery.contrast')} checked={props.contrast} onChange={props.setContrast} />
    </div>
  );
}

function Gallery() {
  const params = new URLSearchParams(location.search);
  const [env, setEnv] = useState(params.get('env') ?? 'accra');
  const [lang, setLang] = useState<string | null>(params.get('lang'));
  const [theme, setTheme] = useState(params.get('theme') ?? 'light');
  const [contrast, setContrast] = useState(params.get('contrast') === 'more');
  const [density, setDensity] = useState(params.get('density') ?? 'comfortable');
  // ?page=charts shows the chart layer.
  const page = params.get('page') === 'charts' ? 'charts' : 'components';
  const environment = EXAMPLE_ENVIRONMENTS[env] ?? Object.values(EXAMPLE_ENVIRONMENTS)[0]!;
  const locale = useMemo(() => resolveLocale({ environment, languagePacks: EXAMPLE_PACKS, userLanguage: lang }), [environment, lang]);

  useEffect(() => {
    const html = document.documentElement;
    html.dataset.theme = theme;
    html.dataset.contrast = contrast ? 'more' : 'standard';
    html.dataset.density = density;
    const q = new URLSearchParams({ env, theme, ...(lang ? { lang } : {}), ...(contrast ? { contrast: 'more' } : {}), ...(density !== 'comfortable' ? { density } : {}), ...(page === 'charts' ? { page } : {}) });
    history.replaceState(null, '', `?${q}`);
  }, [env, lang, theme, contrast, density, page]);

  return (
    <ThyronProvider locale={locale} catalogues={catalogues}>
      <ToastProvider>
        {page === 'charts' ? (
          <ChartsShowcase toolbar={<Toolbar env={env} setEnv={setEnv} lang={locale.language} setLang={setLang} theme={theme} setTheme={setTheme} contrast={contrast} setContrast={setContrast} density={density} setDensity={setDensity} />} />
        ) : (
          <Showcase
            currency={environment.currency!}
            toolbar={<Toolbar env={env} setEnv={setEnv} lang={locale.language} setLang={setLang} theme={theme} setTheme={setTheme} contrast={contrast} setContrast={setContrast} density={density} setDensity={setDensity} />}
          />
        )}
      </ToastProvider>
    </ThyronProvider>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Gallery /></StrictMode>);
