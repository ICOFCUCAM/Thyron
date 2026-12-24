/**
 * "Why was this request refused?" (M22, review item 211): a plain-language
 * reading of a problem code and the rule behind it, keyed by the code the
 * API returns (RFC 9457 `code`). One catalogue, served to the portals and to
 * public-API clients by GET /api/v1/explanations/problem. Each entry is
 * written in every language the customer applications support; the client
 * shows its own. Nothing here is specific to a customer: it explains rules,
 * never another tenant's records. A code not listed is answered as unknown,
 * never guessed.
 */
export type Lang = 'en' | 'fr' | 'ar';
export const CATALOGUE_LANGUAGES: readonly Lang[] = ['en', 'fr', 'ar'];

export interface ProblemExplanation {
  /** What happened, for the person who saw it. */
  plain: Record<Lang, string>;
  /** The rule behind it and where it is enforced. */
  rule: Record<Lang, string>;
  /** What the person can do next. */
  next: Record<Lang, string>;
  /** Where the rule is specified. */
  reference: string;
  /** Who can change the outcome: the person, their administrator, their compliance officer, THYRON, or nobody (a binding limit). */
  who: 'you' | 'administrator' | 'compliance' | 'thyron' | 'nobody';
}

const e = (who: ProblemExplanation['who'], reference: string, plain: Record<Lang, string>, rule: Record<Lang, string>, next: Record<Lang, string>): ProblemExplanation =>
  ({ who, reference, plain, rule, next });

export const PROBLEM_CATALOGUE: Readonly<Record<string, ProblemExplanation>> = {
  'auth.token_missing': e('you', 'specification 08 §1', {
    en: 'You are not signed in, or your sign-in did not reach THYRON.', fr: 'Vous n\'êtes pas connecté, ou votre connexion n\'est pas parvenue à THYRON.',
    ar: 'لم تسجّل الدخول، أو لم يصل تسجيل دخولك إلى THYRON.' }, {
    en: 'Every request needs a sign-in token from the identity provider, except health checks.', fr: 'Chaque requête exige un jeton de connexion du fournisseur d\'identité, sauf les contrôles de santé.',
    ar: 'كل طلب يحتاج إلى رمز تسجيل دخول من مزوّد الهوية، باستثناء فحوص الحالة.' }, {
    en: 'Sign in again.', fr: 'Reconnectez-vous.', ar: 'سجّل الدخول مرة أخرى.' }),
  'auth.token_invalid': e('you', 'specification 08 §1', {
    en: 'Your sign-in could not be verified.', fr: 'Votre connexion n\'a pas pu être vérifiée.', ar: 'تعذّر التحقق من تسجيل دخولك.' }, {
    en: 'THYRON accepts only tokens signed by its own identity provider with an approved algorithm, for this application.',
    fr: 'THYRON n\'accepte que des jetons signés par son propre fournisseur d\'identité, avec un algorithme approuvé, pour cette application.',
    ar: 'لا يقبل THYRON إلا الرموز الموقّعة من مزوّد الهوية الخاص به بخوارزمية معتمدة ولهذا التطبيق.' }, {
    en: 'Sign in again; if it keeps happening, tell your administrator.', fr: 'Reconnectez-vous ; si cela se répète, prévenez votre administrateur.',
    ar: 'سجّل الدخول مرة أخرى؛ وإذا تكرر ذلك فأبلغ المسؤول.' }),
  'auth.token_expired': e('you', 'specification 08 §1; NFR-SE-10', {
    en: 'Your sign-in has expired.', fr: 'Votre connexion a expiré.', ar: 'انتهت صلاحية تسجيل دخولك.' }, {
    en: 'Sign-ins last a limited time and end after a period without activity.', fr: 'Les connexions durent un temps limité et prennent fin après une période d\'inactivité.',
    ar: 'تدوم جلسات الدخول مدة محدودة وتنتهي بعد فترة من عدم النشاط.' }, {
    en: 'Sign in again.', fr: 'Reconnectez-vous.', ar: 'سجّل الدخول مرة أخرى.' }),
  'auth.mfa_required': e('you', 'specification 08 §1; RFC 9470', {
    en: 'This needs a recent sign-in with your second factor.', fr: 'Cette action exige une connexion récente avec votre second facteur.',
    ar: 'يتطلب هذا تسجيل دخول حديثًا باستخدام عامل التحقق الثاني.' }, {
    en: 'Decisions that bind your organisation, and sign-ins from a new device or an unusual country where your country switched risk-based sign-in on, need a multi-factor sign-in within the last few minutes.',
    fr: 'Les décisions qui engagent votre organisation, et les connexions depuis un nouvel appareil ou un pays inhabituel là où votre pays a activé la connexion fondée sur le risque, exigent une connexion à plusieurs facteurs datant de quelques minutes.',
    ar: 'القرارات التي تُلزم مؤسستك، وتسجيلات الدخول من جهاز جديد أو من بلد غير معتاد حيث فعّل بلدك تسجيل الدخول القائم على المخاطر، تحتاج إلى تسجيل دخول متعدد العوامل خلال الدقائق الأخيرة.' }, {
    en: 'Sign in again with your second factor (a one-time code or a passkey).', fr: 'Reconnectez-vous avec votre second facteur (un code à usage unique ou une clé d\'accès).',
    ar: 'سجّل الدخول مجددًا باستخدام العامل الثاني (رمز لمرة واحدة أو مفتاح مرور).' }),
  'auth.session_revoked': e('you', 'specification 08 §1; migration 0057', {
    en: 'This sign-in session was ended from the security centre.', fr: 'Cette session a été fermée depuis le centre de sécurité.',
    ar: 'أُنهيت جلسة الدخول هذه من مركز الأمان.' }, {
    en: 'You, or the administrator who oversees your account, can end any of your sessions; THYRON refuses it from then on.',
    fr: 'Vous-même, ou l\'administrateur qui supervise votre compte, pouvez fermer n\'importe laquelle de vos sessions ; THYRON la refuse dès lors.',
    ar: 'يمكنك أنت أو المسؤول الذي يشرف على حسابك إنهاء أي من جلساتك؛ ويرفضها THYRON بعد ذلك.' }, {
    en: 'Sign in again. If you did not end it, check your security centre and tell your administrator.',
    fr: 'Reconnectez-vous. Si vous ne l\'avez pas fermée, consultez votre centre de sécurité et prévenez votre administrateur.',
    ar: 'سجّل الدخول مجددًا. إن لم تُنهها بنفسك فراجع مركز الأمان وأبلغ المسؤول.' }),
  'auth.role_required': e('administrator', 'specification 08 §4 (roles and permissions)', {
    en: 'Your role does not allow this.', fr: 'Votre rôle ne le permet pas.', ar: 'دورك لا يسمح بذلك.' }, {
    en: 'Each operation names the roles that may call it; the database checks them again.', fr: 'Chaque opération nomme les rôles autorisés ; la base de données les vérifie à nouveau.',
    ar: 'تحدد كل عملية الأدوار المسموح لها؛ وتتحقق قاعدة البيانات منها مرة أخرى.' }, {
    en: 'Ask your administrator for the role if your work needs it.', fr: 'Demandez ce rôle à votre administrateur si votre travail l\'exige.',
    ar: 'اطلب الدور من المسؤول إذا كان عملك يحتاجه.' }),
  'identity.not_provisioned': e('administrator', 'specification 08 §4', {
    en: 'You are signed in, but you are not a member of any organisation here.', fr: 'Vous êtes connecté, mais vous n\'êtes membre d\'aucune organisation ici.',
    ar: 'أنت مسجّل الدخول، لكنك لست عضوًا في أي مؤسسة هنا.' }, {
    en: 'Access comes from an invitation accepted, or from your organisation\'s directory.', fr: 'L\'accès vient d\'une invitation acceptée ou de l\'annuaire de votre organisation.',
    ar: 'يأتي الوصول من دعوة مقبولة أو من دليل مؤسستك.' }, {
    en: 'Accept your invitation, or ask your administrator to invite you.', fr: 'Acceptez votre invitation, ou demandez à votre administrateur de vous inviter.',
    ar: 'اقبل دعوتك، أو اطلب من المسؤول دعوتك.' }),
  'identity.workspace_required': e('you', 'specification 07 §1 (X-Workspace-Id)', {
    en: 'You work in several workspaces; this request did not say which one.', fr: 'Vous travaillez dans plusieurs espaces ; cette requête ne précisait pas lequel.',
    ar: 'أنت تعمل في عدة مساحات عمل؛ ولم يحدد هذا الطلب أيها.' }, {
    en: 'A request runs in exactly one workspace, so nothing from another one is mixed in.', fr: 'Une requête s\'exécute dans un seul espace, pour que rien d\'un autre n\'y soit mêlé.',
    ar: 'يُنفَّذ الطلب في مساحة عمل واحدة فقط حتى لا يختلط به شيء من مساحة أخرى.' }, {
    en: 'Choose a workspace and try again.', fr: 'Choisissez un espace et réessayez.', ar: 'اختر مساحة عمل وحاول مرة أخرى.' }),
  'identity.workspace_not_permitted': e('administrator', 'specification 08 §4', {
    en: 'You have no access to that workspace.', fr: 'Vous n\'avez pas accès à cet espace.', ar: 'ليس لديك وصول إلى مساحة العمل تلك.' }, {
    en: 'Access is per workspace, from a membership.', fr: 'L\'accès se fait par espace, à partir d\'une adhésion.', ar: 'يكون الوصول لكل مساحة عمل عبر العضوية.' }, {
    en: 'Ask your administrator for a membership there.', fr: 'Demandez une adhésion à votre administrateur.', ar: 'اطلب من المسؤول عضوية هناك.' }),
  'identity.tenant_not_permitted': e('administrator', 'specification 08 §4', {
    en: 'Your sign-in names an organisation you do not belong to.', fr: 'Votre connexion désigne une organisation dont vous n\'êtes pas membre.',
    ar: 'يشير تسجيل دخولك إلى مؤسسة لست عضوًا فيها.' }, {
    en: 'The organisation comes from your sign-in, never from the request.', fr: 'L\'organisation vient de votre connexion, jamais de la requête.',
    ar: 'تأتي المؤسسة من تسجيل دخولك، وليس من الطلب أبدًا.' }, {
    en: 'Sign in to the right organisation.', fr: 'Connectez-vous à la bonne organisation.', ar: 'سجّل الدخول إلى المؤسسة الصحيحة.' }),
  'commercial.module_not_enabled': e('administrator', 'specification 11 (module entitlements)', {
    en: 'Your organisation\'s licence does not include this module.', fr: 'La licence de votre organisation n\'inclut pas ce module.',
    ar: 'لا يتضمن ترخيص مؤسستك هذه الوحدة.' }, {
    en: 'Each module is used only where the licence entitles it.', fr: 'Chaque module n\'est utilisé que si la licence y donne droit.',
    ar: 'لا تُستخدم كل وحدة إلا حيث يخوّلها الترخيص.' }, {
    en: 'Your tenant owner can ask THYRON about adding it.', fr: 'Le propriétaire de votre organisation peut demander à THYRON de l\'ajouter.',
    ar: 'يمكن لمالك المؤسسة أن يطلب من THYRON إضافتها.' }),
  'request.rate_limited': e('you', 'specification 11 (licence limits); RFC 9331 headers', {
    en: 'Too many requests in a short time.', fr: 'Trop de requêtes en peu de temps.', ar: 'طلبات كثيرة جدًا في وقت قصير.' }, {
    en: 'Each organisation has a request rate from its licence, so one cannot slow the others.', fr: 'Chaque organisation a un débit fixé par sa licence, pour qu\'aucune ne ralentisse les autres.',
    ar: 'لكل مؤسسة معدل طلبات وفق ترخيصها، حتى لا تبطئ إحداها الأخرى.' }, {
    en: 'Wait a moment and try again.', fr: 'Patientez un instant et réessayez.', ar: 'انتظر قليلًا وحاول مرة أخرى.' }),
  'request.invalid': e('you', 'specification 07 §1', {
    en: 'Something in the request was not valid.', fr: 'Un élément de la requête n\'était pas valide.', ar: 'كان شيء في الطلب غير صالح.' }, {
    en: 'Each field is checked against the API contract; the problem lists which ones.', fr: 'Chaque champ est vérifié selon le contrat d\'API ; le problème indique lesquels.',
    ar: 'يُفحص كل حقل وفق عقد الواجهة البرمجية؛ وتوضح المشكلة أي الحقول.' }, {
    en: 'Correct the fields named and try again.', fr: 'Corrigez les champs indiqués et réessayez.', ar: 'صحّح الحقول المذكورة وحاول مرة أخرى.' }),
  'request.not_found': e('nobody', 'specification 08 §4 (row-level security)', {
    en: 'It does not exist, or you may not see it.', fr: 'Cela n\'existe pas, ou vous ne pouvez pas le voir.', ar: 'غير موجود، أو لا يُسمح لك برؤيته.' }, {
    en: 'THYRON answers the same way for both, so nobody learns what exists outside their access.', fr: 'THYRON répond de la même façon dans les deux cas, pour que personne n\'apprenne ce qui existe hors de son accès.',
    ar: 'يجيب THYRON بالطريقة نفسها في الحالتين، كي لا يعرف أحد ما يوجد خارج نطاق وصوله.' }, {
    en: 'Check the link, or ask whoever shared it.', fr: 'Vérifiez le lien, ou demandez à la personne qui l\'a partagé.', ar: 'تحقق من الرابط أو اسأل من شاركه.' }),
  'request.conflict': e('you', 'specification 07 §1', {
    en: 'It changed in the meantime, or it already exists.', fr: 'Cela a changé entre-temps, ou existe déjà.', ar: 'تغيّر في الأثناء، أو موجود بالفعل.' }, {
    en: 'Changes apply to the current state only, never over someone else\'s change.', fr: 'Les changements s\'appliquent à l\'état actuel uniquement, jamais par-dessus celui d\'un autre.',
    ar: 'تنطبق التغييرات على الحالة الحالية فقط، ولا تُكتب فوق تغيير شخص آخر.' }, {
    en: 'Reload and try again.', fr: 'Rechargez et réessayez.', ar: 'أعد التحميل وحاول مرة أخرى.' }),
  'rule.violated': e('nobody', 'the database rules of the record concerned', {
    en: 'A platform rule refused the change.', fr: 'Une règle de la plateforme a refusé le changement.', ar: 'رفضت إحدى قواعد المنصة التغيير.' }, {
    en: 'The database enforces each rule last, whatever the application allowed; the message names the rule.',
    fr: 'La base de données applique chaque règle en dernier, quoi que l\'application ait permis ; le message nomme la règle.',
    ar: 'تطبّق قاعدة البيانات كل قاعدة في النهاية مهما سمح التطبيق؛ وتسمّي الرسالة القاعدة.' }, {
    en: 'Read the message; change what it names.', fr: 'Lisez le message ; modifiez ce qu\'il indique.', ar: 'اقرأ الرسالة وغيّر ما تذكره.' }),
  'residency.wrong_region': e('nobody', 'specification 20 NFR-DRS-01; ADR-0040', {
    en: 'Your organisation\'s data is kept in another region, and this server may not serve it.', fr: 'Les données de votre organisation sont conservées dans une autre région, que ce serveur ne peut pas servir.',
    ar: 'تُحفظ بيانات مؤسستك في منطقة أخرى، ولا يجوز لهذا الخادم تقديمها.' }, {
    en: 'Each organisation\'s data stays in its country\'s data region; a server elsewhere refuses rather than copy it.',
    fr: 'Les données de chaque organisation restent dans la région de son pays ; un serveur ailleurs refuse plutôt que de les copier.',
    ar: 'تبقى بيانات كل مؤسسة في منطقة بيانات بلدها؛ ويرفض الخادم الموجود في مكان آخر بدلًا من نسخها.' }, {
    en: 'Use your organisation\'s own address of THYRON.', fr: 'Utilisez l\'adresse de THYRON propre à votre organisation.', ar: 'استخدم عنوان THYRON الخاص بمؤسستك.' }),
  'ethics.review_required': e('compliance', 'migration 0058; specification 09 (responsible use)', {
    en: 'This sensitive use needs an approved ethics review first.', fr: 'Cet usage sensible exige d\'abord une revue éthique approuvée.',
    ar: 'يحتاج هذا الاستخدام الحساس أولًا إلى مراجعة أخلاقية معتمدة.' }, {
    en: 'Coordinated-activity detection, forensic web capture, watchlists of individuals and guest access are switched on only after named reviewers approved the purpose and safeguards, in addition to the country\'s own rules.',
    fr: 'La détection d\'activités coordonnées, la capture web probante, les listes de surveillance de personnes et l\'accès invité ne sont activés qu\'après l\'approbation de l\'objectif et des garanties par des réviseurs nommés, en plus des règles du pays.',
    ar: 'لا تُفعَّل كشف النشاط المنسق والالتقاط الجنائي للويب وقوائم مراقبة الأفراد ووصول الضيوف إلا بعد موافقة مراجعين مسمّين على الغرض والضمانات، إضافة إلى قواعد البلد نفسه.' }, {
    en: 'Your tenant owner asks for a review in the trust centre.', fr: 'Le propriétaire de votre organisation demande une revue dans le centre de confiance.',
    ar: 'يطلب مالك المؤسسة مراجعة في مركز الثقة.' }),
  'intelligence.not_permitted_in_country': e('nobody', 'specification 09 §3 (legal packs)', {
    en: 'Your country\'s rules do not permit this.', fr: 'Les règles de votre pays ne le permettent pas.', ar: 'قواعد بلدك لا تسمح بذلك.' }, {
    en: 'A capability is available only where the country\'s approved legal pack permits it; no review and no setting overrides that.',
    fr: 'Une capacité n\'est disponible que là où le dossier juridique approuvé du pays la permet ; aucune revue ni aucun réglage ne l\'emporte.',
    ar: 'لا تتوفر القدرة إلا حيث تسمح بها الحزمة القانونية المعتمدة للبلد؛ ولا تتجاوز ذلك أي مراجعة أو إعداد.' }, {
    en: 'None in the product; the country\'s legal pack would have to change.', fr: 'Aucune dans le produit ; il faudrait modifier le dossier juridique du pays.',
    ar: 'لا شيء داخل المنتج؛ يجب أن تتغير الحزمة القانونية للبلد.' }),
  'intelligence.authorisation_required': e('compliance', 'specification 19 §8 (legal authorisations)', {
    en: 'This needs an active legal authorisation.', fr: 'Cela exige une autorisation légale en cours.', ar: 'يتطلب هذا إذنًا قانونيًا ساريًا.' }, {
    en: 'Collection about private individuals happens only under an active, verified authorisation that covers it.',
    fr: 'La collecte concernant des personnes privées n\'a lieu que sous une autorisation active et vérifiée qui la couvre.',
    ar: 'لا يتم جمع المعلومات عن الأفراد إلا بموجب إذن ساري ومتحقق منه يغطي ذلك.' }, {
    en: 'Your compliance officer records the authorisation.', fr: 'Votre responsable de la conformité enregistre l\'autorisation.', ar: 'يسجّل مسؤول الامتثال الإذن.' }),
  'collaboration.guest_access_off': e('administrator', 'migration 0054 (D-43)', {
    en: 'Guest access is switched off.', fr: 'L\'accès invité est désactivé.', ar: 'وصول الضيوف معطّل.' }, {
    en: 'Guests are allowed only where both the country and your organisation switched it on, within your limits.',
    fr: 'Les invités ne sont admis que si le pays et votre organisation l\'ont activé, dans vos limites.',
    ar: 'لا يُسمح بالضيوف إلا حيث فعّل البلد ومؤسستك ذلك، ضمن حدودكم.' }, {
    en: 'Your tenant owner decides.', fr: 'Le propriétaire de votre organisation décide.', ar: 'يقرر مالك المؤسسة.' }),
  'audit.not_permitted': e('administrator', 'specification 08 §7', {
    en: 'Only auditors and compliance officers read the audit log.', fr: 'Seuls les auditeurs et les responsables de la conformité lisent le journal d\'audit.',
    ar: 'لا يقرأ سجل التدقيق إلا المدققون ومسؤولو الامتثال.' }, {
    en: 'The audit log is read only by holders of the audit permission, and each reading is itself recorded.',
    fr: 'Le journal d\'audit n\'est lu que par les titulaires de la permission d\'audit, et chaque lecture est elle-même enregistrée.',
    ar: 'لا يقرأ سجل التدقيق إلا حاملو صلاحية التدقيق، وكل قراءة تُسجَّل بدورها.' }, {
    en: 'Ask your compliance officer.', fr: 'Demandez à votre responsable de la conformité.', ar: 'اسأل مسؤول الامتثال.' }),
  'studio.feature_not_configured': e('thyron', 'the deployment\'s configuration', {
    en: 'This feature is not set up on your deployment.', fr: 'Cette fonction n\'est pas configurée sur votre déploiement.', ar: 'هذه الميزة غير مهيأة في نشرك.' }, {
    en: 'Features that depend on a provider or an owner decision stay off until they are configured.', fr: 'Les fonctions qui dépendent d\'un fournisseur ou d\'une décision restent désactivées jusqu\'à leur configuration.',
    ar: 'تبقى الميزات التي تعتمد على مزوّد أو على قرار معطلة حتى تُهيأ.' }, {
    en: 'Ask THYRON support.', fr: 'Demandez au support de THYRON.', ar: 'اسأل دعم THYRON.' }),
  'publishing.suspended': e('administrator', 'migration 0038 (publishing kill switch)', {
    en: 'Publishing is suspended for your organisation.', fr: 'La publication est suspendue pour votre organisation.', ar: 'النشر معلّق لمؤسستك.' }, {
    en: 'A tenant owner can stop all publishing at once; nothing is published until it is lifted.', fr: 'Un propriétaire peut arrêter toute publication d\'un coup ; rien n\'est publié avant la levée.',
    ar: 'يمكن لمالك المؤسسة إيقاف كل النشر دفعة واحدة؛ ولا يُنشر شيء حتى يُرفع التعليق.' }, {
    en: 'Ask your tenant owner.', fr: 'Demandez au propriétaire de votre organisation.', ar: 'اسأل مالك المؤسسة.' }),
};

export function explainProblem(code: string): ({ code: string; known: true } & ProblemExplanation) | { code: string; known: false } {
  const x = Object.prototype.hasOwnProperty.call(PROBLEM_CATALOGUE, code) ? PROBLEM_CATALOGUE[code] : undefined;
  return x ? { code, known: true, ...x } : { code, known: false };
}
