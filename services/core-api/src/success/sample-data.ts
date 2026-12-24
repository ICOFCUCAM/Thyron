/**
 * The training sandbox's example data (M22, review item 233): a synthetic
 * dataset generated from a seed, in the language and time zone the trainer
 * chooses (none is assumed). Organisations and places are invented; no real
 * country's institutions or people appear. Every title and name begins with
 * the example label of the chosen language, and the database refuses a
 * dataset or a row without it (organisation.load_sandbox_dataset).
 *
 * Deterministic: the same seed, language and time zone give the same data.
 */

export interface SampleDataset {
  synthetic: true;
  generator: string;
  seed: number;
  label: string;
  language: string;
  time_zone: string;
  organisations: string[];
  places: string[];
  sources: { name: string; source_type: string; access_terms: string; reliability: string }[];
  alerts: { title: string; severity: string; module_code: string; minutes_ago: number }[];
  incidents: { title: string; severity: string; category: string }[];
  content: { title: string; body: string; content_type: string }[];
}

export const GENERATOR = 'thyron-sample-data/1';

interface Vocabulary {
  label: string;
  places: string[];
  organisations: (place: string) => string[];
  sourceTerms: string;
  sources: ((place: string) => [string, string])[];
  alerts: ((place: string) => string)[];
  incidents: ((place: string) => [string, string])[];
  content: ((place: string, org: string) => [string, string, string])[];
}

// Invented names only: none is meant to name a real place, institution or person.
const VOCABULARY: Record<string, Vocabulary> = {
  en: {
    label: 'Example data:',
    places: ['Brindlemoor', 'Quillhaven', 'Tamberlow', 'Veldmarsh', 'Orrinstead', 'Calvenreach', 'Mistralee', 'Sorrowfen'],
    organisations: (p) => [`${p} Ministry of Example Affairs`, `${p} Example Water Authority`, `${p} Example Transport Board`],
    sourceTerms: 'Example data generated for training; not a real source and not to be cited.',
    sources: [(p) => [`${p} Example Gazette`, 'news_media'], (p) => [`${p} Example Radio`, 'news_media'], (p) => [`${p} Example Civic Forum`, 'public_web'],
      (p) => [`${p} Example Field Reports`, 'internal_report']],
    alerts: [(p) => `Rumour about the ${p} bridge closure spreads on a forum`, (p) => `Spike in posts about water quality in ${p}`,
      (p) => `Impersonation of the ${p} transport board on a social account`, (p) => `Questions about the ${p} vaccination schedule`,
      (p) => `Misleading image of flooding attributed to ${p}`],
    incidents: [(p) => [`Website of the ${p} water authority unavailable`, 'service_outage'], (p) => [`False notice of a ${p} road closure`, 'disinformation']],
    content: [(p, o) => [`Statement on the ${p} bridge works`, `${o} confirms that the bridge stays open during the works. This is example text for training.`, 'public_statement'],
      (p, o) => [`Water quality in ${p}: the facts`, `${o} publishes the latest test results. This is example text for training.`, 'fact_sheet'],
      (p) => [`Timetable changes in ${p}`, `New timetables apply from next month. This is example text for training.`, 'public_announcement']],
  },
  fr: {
    label: 'Données d\'exemple :',
    places: ['Valombre', 'Brumeval', 'Roches-Ambrées', 'Saint-Ondin', 'Clairvasque', 'Morteverne', 'Pré-Sylvain', 'Ondelac'],
    organisations: (p) => [`Ministère des Affaires d'exemple de ${p}`, `Office des eaux d'exemple de ${p}`, `Régie des transports d'exemple de ${p}`],
    sourceTerms: 'Données d\'exemple générées pour la formation ; pas une source réelle, à ne pas citer.',
    sources: [(p) => [`Gazette d'exemple de ${p}`, 'news_media'], (p) => [`Radio d'exemple de ${p}`, 'news_media'], (p) => [`Forum citoyen d'exemple de ${p}`, 'public_web'],
      (p) => [`Rapports de terrain d'exemple de ${p}`, 'internal_report']],
    alerts: [(p) => `Rumeur sur la fermeture du pont de ${p} sur un forum`, (p) => `Hausse des messages sur la qualité de l'eau à ${p}`,
      (p) => `Usurpation de la régie des transports de ${p} sur un compte social`, (p) => `Questions sur le calendrier de vaccination de ${p}`,
      (p) => `Image trompeuse d'inondation attribuée à ${p}`],
    incidents: [(p) => [`Site de l'office des eaux de ${p} indisponible`, 'service_outage'], (p) => [`Faux avis de fermeture de route à ${p}`, 'disinformation']],
    content: [(p, o) => [`Déclaration sur les travaux du pont de ${p}`, `${o} confirme que le pont reste ouvert pendant les travaux. Texte d'exemple pour la formation.`, 'public_statement'],
      (p, o) => [`Qualité de l'eau à ${p} : les faits`, `${o} publie les derniers résultats d'analyse. Texte d'exemple pour la formation.`, 'fact_sheet'],
      (p) => [`Changements d'horaires à ${p}`, `Les nouveaux horaires s'appliquent le mois prochain. Texte d'exemple pour la formation.`, 'public_announcement']],
  },
  ar: {
    label: 'بيانات مثال:',
    places: ['وادي السراب', 'تلّ الضباب', 'مرج العنبر', 'قرية النسيم البعيد', 'سهل الفوانيس', 'جزيرة الأصداء', 'رابية القمر الفضي', 'واحة الظلال'],
    organisations: (p) => [`وزارة الشؤون التجريبية في ${p}`, `هيئة المياه التجريبية في ${p}`, `مجلس النقل التجريبي في ${p}`],
    sourceTerms: 'بيانات مثال أُنشئت للتدريب؛ ليست مصدرًا حقيقيًا ولا يُستشهد بها.',
    sources: [(p) => [`جريدة ${p} التجريبية`, 'news_media'], (p) => [`إذاعة ${p} التجريبية`, 'news_media'], (p) => [`منتدى ${p} المدني التجريبي`, 'public_web'],
      (p) => [`تقارير ميدانية تجريبية من ${p}`, 'internal_report']],
    alerts: [(p) => `شائعة عن إغلاق جسر ${p} تنتشر في منتدى`, (p) => `ارتفاع المنشورات عن جودة المياه في ${p}`,
      (p) => `انتحال صفة مجلس النقل في ${p} على حساب اجتماعي`, (p) => `أسئلة عن جدول التطعيم في ${p}`, (p) => `صورة مضللة لفيضان منسوبة إلى ${p}`],
    incidents: [(p) => [`موقع هيئة المياه في ${p} متوقف`, 'service_outage'], (p) => [`إشعار كاذب بإغلاق طريق في ${p}`, 'disinformation']],
    content: [(p, o) => [`بيان بشأن أعمال جسر ${p}`, `تؤكد ${o} أن الجسر يبقى مفتوحًا أثناء الأعمال. هذا نص مثال للتدريب.`, 'public_statement'],
      (p, o) => [`جودة المياه في ${p}: الحقائق`, `تنشر ${o} أحدث نتائج الفحوص. هذا نص مثال للتدريب.`, 'fact_sheet'],
      (p) => [`تغييرات المواعيد في ${p}`, `تسري المواعيد الجديدة اعتبارًا من الشهر المقبل. هذا نص مثال للتدريب.`, 'public_announcement']],
  },
};

/** The languages the generator writes (by primary language subtag). */
export const SAMPLE_LANGUAGES = Object.keys(VOCABULARY);

export class SampleLanguageUnsupported extends Error {
  constructor(readonly language: string) { super(`no example vocabulary for ${language}`); }
}

/** A small seeded generator (mulberry32). */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSampleDataset(opts: { language: string; timeZone: string; seed: number }): SampleDataset {
  const v = VOCABULARY[opts.language.toLowerCase().split('-')[0]!];
  if (!v) throw new SampleLanguageUnsupported(opts.language);
  const rnd = prng(opts.seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const shuffled = [...v.places].sort(() => rnd() - 0.5);
  const places = shuffled.slice(0, 2);
  const home = places[0]!;
  const organisations = v.organisations(home);
  const lab = (s: string) => `${v.label} ${s}`;
  const severities = ['low', 'medium', 'medium', 'high', 'info'] as const;
  return {
    synthetic: true,
    generator: GENERATOR,
    seed: opts.seed,
    label: v.label,
    language: opts.language,
    time_zone: opts.timeZone,
    organisations,
    places,
    sources: v.sources.map((f) => {
      const [name, type] = f(pick(places));
      return { name: lab(name), source_type: type, access_terms: v.sourceTerms, reliability: pick(['A', 'B', 'C']) };
    }),
    alerts: v.alerts.map((f, i) => ({ title: lab(f(pick(places))), severity: severities[i % severities.length]!, module_code: 'media_monitoring',
      minutes_ago: 15 + Math.floor(rnd() * 60 * 24 * 3) })),
    incidents: v.incidents.map((f, i) => {
      const [title, category] = f(home);
      return { title: lab(title), severity: i === 0 ? 'SEV3' : 'SEV2', category };
    }),
    content: v.content.map((f) => {
      const [title, body, type] = f(home, pick(organisations));
      return { title: lab(title), body: `${v.label} ${body}`, content_type: type };
    }),
  };
}
