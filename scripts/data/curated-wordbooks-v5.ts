/**
 * Lumina Translate — Milestone 5 Curated Specialized English Wordbooks (16 -> 20 Preset Books)
 *
 * 1. preset-gre-3000      : GRE 3000 镇考核心与逻辑高频词 (curated high-yield Verbal + logical nuance tiers)
 * 2. preset-spoken-idioms : 地道口语与美剧高频习语（Idioms & Expressions）(thematic multi-word idioms)
 * 3. preset-finance-law   : 金融、商业与法律精读核心词 (macroeconomics, markets, M&A, contracts, compliance)
 * 4. preset-biomed-sci    : 生物医学与前沿自然科学核心词 (clinical medicine, genetics, neuro, physics, climate)
 */

export interface CuratedBookUnit {
  unit: string;
  words: string[];
}

export const SPOKEN_IDIOMS_UNITS: CuratedBookUnit[] = [
  {
    unit: 'Unit 1 · 日常高频反应',
    words: [
      'no brainer', 'piece of cake', 'break a leg', 'call it a day', 'cut it out', 'hang in there',
      'hit the sack', 'hit the road', 'long story short', 'make sense', 'never mind', 'no wonder',
      'off the top of my head', 'once in a blue moon', 'out of the blue', 'pull someone\'s leg',
      'ring a bell', 'rule of thumb', 'second thoughts', 'sleep on it', 'so far so good',
      'speak of the devil', 'take it easy', 'the last straw', 'time flies', 'under the weather',
      'up in the air', 'wrap up', 'you bet', 'fair enough', 'beats me', 'my bad', 'no big deal',
      'take a rain check', 'touch wood', 'bite your tongue', 'blow off steam', 'break the ice',
      'catch some rays', 'cost an arm and a leg', 'couch potato', 'cry over spilled milk',
      'down to earth', 'easier said than done', 'every now and then', 'get out of hand',
      'give it a shot', 'go with the flow', 'good grief', 'hold your horses',
    ],
  },
  {
    unit: 'Unit 2 · 职场沟通与项目推进',
    words: [
      'on the same page', 'touch base', 'circle back', 'back to the drawing board', 'ballpark figure',
      'bandwidth', 'big picture', 'boil the ocean', 'bottom line', 'bring to the table',
      'burn the midnight oil', 'by the book', 'call the shots', 'close the loop', 'corner the market',
      'cut corners', 'deep dive', 'deliver the goods', 'dot the i\'s', 'double down', 'drill down',
      'elephant in the room', 'fast track', 'game changer', 'get the ball rolling', 'go the extra mile',
      'ground floor', 'hands down', 'in the loop', 'in the pipeline', 'jump the gun',
      'keep someone posted', 'learn the ropes', 'level playing field', 'low hanging fruit',
      'move the needle', 'no strings attached', 'off the record', 'on the back burner',
      'on the fence', 'out of the loop', 'pain point', 'play it by ear', 'pull strings',
      'push the envelope', 'put on hold', 'raise the bar', 'red tape', 'rock the boat',
      'run it by', 'silver bullet', 'skin in the game', 'step up to the plate', 'table a motion',
      'take ownership', 'think outside the box', 'throw under the bus', 'up to speed', 'win-win',
    ],
  },
  {
    unit: 'Unit 3 · 决策、风险与危机处理',
    words: [
      'bite the bullet', 'burn bridges', 'catch 22', 'cross that bridge', 'cut your losses',
      'devil\'s advocate', 'dodge a bullet', 'don\'t put all your eggs in one basket', 'face the music',
      'fall through the cracks', 'fine line', 'go out on a limb', 'hard pill to swallow',
      'hedging your bets', 'hit a snag', 'in hot water', 'in the dark', 'jump ship',
      'leap of faith', 'make or break', 'miss the boat', 'nip in the bud', 'on thin ice',
      'open a can of worms', 'out of the frying pan', 'out of the woods', 'play with fire',
      'point of no return', 'put all cards on the table', 'red flag', 'roll the dice',
      'save for a rainy day', 'sink or swim', 'skate on thin ice', 'slippery slope',
      'take a calculated risk', 'take the plunge', 'throw caution to the wind', 'tip of the iceberg',
      'tread carefully', 'turn the tide', 'uphill battle', 'walk a tightrope', 'weather the storm',
      'weigh the pros and cons', 'wildcard', 'worst case scenario', 'zero sum game',
    ],
  },
  {
    unit: 'Unit 4 · 情绪、人际与社交表达',
    words: [
      'bad blood', 'bend over backwards', 'butterflies in my stomach', 'cold shoulder', 'drive up the wall',
      'fall out with', 'feel blue', 'get along with', 'get cold feet', 'get on someone\'s nerves',
      'give the benefit of the doubt', 'go behind someone\'s back', 'green with envy', 'hard feelings',
      'have a chip on one\'s shoulder', 'have a soft spot for', 'heart to heart', 'hit it off',
      'hold a grudge', 'in someone\'s shoes', 'keep at arm\'s length', 'keep a straight face',
      'kill with kindness', 'know inside out', 'leave someone hanging', 'let someone down',
      'lose one\'s temper', 'make amends', 'make up with', 'on cloud nine', 'over the moon',
      'rub the wrong way', 'see eye to eye', 'speak one\'s mind', 'spill the beans',
      'stab in the back', 'stand by someone', 'take for granted', 'take personally',
      'take to heart', 'thick skin', 'through thick and thin', 'turn a blind eye',
      'walk on eggshells', 'wear one\'s heart on one\'s sleeve', 'white lie',
    ],
  },
  {
    unit: 'Unit 5 · 观点辩论与说服谈判',
    words: [
      'add fuel to the fire', 'agree to disagree', 'beat around the bush', 'beg the question',
      'between the lines', 'blow out of proportion', 'call someone out', 'come to terms with',
      'cut to the chase', 'drive home a point', 'food for thought', 'for the sake of argument',
      'get straight to the point', 'give and take', 'grain of salt', 'half baked',
      'hear someone out', 'hit the nail on the head', 'in a nutshell', 'in hindsight',
      'in the same boat', 'jump to conclusions', 'keep an open mind', 'make a case for',
      'meet halfway', 'miss the point', 'no pun intended', 'off base', 'on the other hand',
      'play devil\'s advocate', 'point blank', 'pull no punches', 'put words in someone\'s mouth',
      'read between the lines', 'set the record straight', 'split hairs', 'stand one\'s ground',
      'straw man', 'take a stand', 'talk in circles', 'the jury is out', 'to say the least',
      'twist someone\'s arm', 'water under the bridge', 'word of mouth',
    ],
  },
  {
    unit: 'Unit 6 · 成功、成长与转变',
    words: [
      'ahead of the curve', 'all in all', 'back on track', 'best of both worlds', 'blessing in disguise',
      'break new ground', 'come a long way', 'come into play', 'come of age', 'come up short',
      'cream of the crop', 'crushing it', 'dawn on someone', 'do justice to', 'fall into place',
      'from scratch', 'get the hang of', 'go viral', 'hit the ground running', 'in full swing',
      'in the long run', 'keep pace with', 'knock it out of the park', 'land on one\'s feet',
      'live up to', 'make a comeback', 'make ends meet', 'make waves', 'off the charts',
      'on a roll', 'pay dividends', 'pay off', 'pick up the pace', 'pull it off',
      'rise to the occasion', 'second wind', 'set the stage', 'silver lining', 'stand the test of time',
      'start from square one', 'steal the show', 'take off', 'turn a new leaf', 'turn the corner',
      'up and running', 'worth its weight in gold',
    ],
  },
];

export const FINANCE_LAW_UNITS: CuratedBookUnit[] = [
  {
    unit: 'Unit 1 · 宏观经济与货币政策',
    words: [
      'macroeconomic', 'inflation', 'deflation', 'stagflation', 'recession', 'depression', 'stimulus',
      'austerity', 'fiscal', 'monetary', 'liquidity', 'solvency', 'insolvency', 'sovereign', 'tariff',
      'subsidy', 'quota', 'embargo', 'sanction', 'deficit', 'surplus', 'gdp', 'cpi', 'yield',
      'benchmark', 'hawkish', 'dovish', 'tightening', 'easing', 'quantitative', 'currency', 'devaluation',
      'appreciation', 'exchange', 'parity', 'remittance', 'treasury', 'central', 'reserve', 'disinflation',
      'hyperinflation', 'cyclical', 'countercyclical', 'structural', 'productivity', 'equilibrium',
      'elasticity', 'externality', 'monopoly', 'oligopoly', 'cartel', 'antitrust', 'deregulation',
      'privatization', 'nationalization', 'protectionism', 'globalization', 'mercantilism', 'arbitrage',
    ],
  },
  {
    unit: 'Unit 2 · 资本市场、股权与固收',
    words: [
      'equity', 'bond', 'debenture', 'derivative', 'futures', 'option', 'swap', 'hedge', 'volatility',
      'bullish', 'bearish', 'rally', 'correction', 'drawdown', 'shortfall', 'dividend', 'buyback',
      'valuation', 'multiple', 'capitalization', 'underwrite', 'prospectus', 'ipo', 'spac', 'syndicate',
      'custodian', 'brokerage', 'clearing', 'settlement', 'margin', 'collateral', 'leverage', 'deleveraging',
      'securitization', 'tranche', 'covenant', 'default', 'delinquency', 'foreclosure', 'restructuring',
      'haircut', 'maturity', 'coupon', 'spread', 'basis', 'duration', 'convexity', 'alpha', 'beta',
      'sharpe', 'index', 'etf', 'endowment', 'pension', 'fiduciary', 'mandate', 'allocation', 'rebalance',
      'illiquid', 'distressed', 'mezzanine', 'convertible', 'preferred', 'dilution', 'vesting',
    ],
  },
  {
    unit: 'Unit 3 · 公司财务、审计与并购',
    words: [
      'revenue', 'earnings', 'ebitda', 'amortization', 'depreciation', 'accrual', 'payable', 'receivable',
      'inventory', 'ledger', 'balance', 'cashflow', 'solvency', 'goodwill', 'intangible', 'impairment',
      'write-off', 'provision', 'contingent', 'liability', 'asset', 'equity', 'retained', 'auditor',
      'reconciliation', 'restatement', 'materiality', 'disclosure', 'footnote', 'governance', 'board',
      'shareholder', 'stakeholder', 'proxy', 'activist', 'takeover', 'acquisition', 'merger', 'divestiture',
      'spinoff', 'synergy', 'accretive', 'dilutive', 'due diligence', 'term sheet', 'escrow', 'earnout',
      'indemnity', 'warranty', 'representation', 'closing', 'valuation', 'discount', 'hurdle', 'irr',
      'payback', 'capex', 'opex', 'working capital', 'burn rate', 'runway', 'breakeven', 'profitability',
    ],
  },
  {
    unit: 'Unit 4 · 合同法、知识产权与商事条款',
    words: [
      'contract', 'agreement', 'covenant', 'clause', 'provision', 'stipulation', 'addendum', 'amendment',
      'annex', 'schedule', 'recital', 'preamble', 'consideration', 'offer', 'acceptance', 'breach',
      'remedy', 'damages', 'liquidated', 'punitive', 'injunction', 'specific performance', 'rescission',
      'termination', 'expiration', 'renewal', 'assignment', 'novate', 'subcontract', 'indemnify',
      'indemnification', 'hold harmless', 'force majeure', 'severability', 'waiver', 'estoppel',
      'confidentiality', 'nondisclosure', 'noncompete', 'exclusivity', 'royalty', 'license', 'sublicense',
      'patent', 'trademark', 'copyright', 'infringement', 'misappropriation', 'trade secret', 'prior art',
      'jurisdiction', 'venue', 'governing law', 'arbitration', 'mediation', 'conciliate', 'enforceability',
      'void', 'voidable', 'unenforceable', 'unconscionable', 'fiduciary', 'negligence', 'malpractice',
    ],
  },
  {
    unit: 'Unit 5 · 诉讼、监管与合规治理',
    words: [
      'litigation', 'lawsuit', 'plaintiff', 'defendant', 'claimant', 'respondent', 'appellant', 'appellee',
      'counsel', 'attorney', 'barrister', 'solicitor', 'magistrate', 'tribunal', 'docket', 'pleading',
      'complaint', 'subpoena', 'summons', 'deposition', 'affidavit', 'testimony', 'discovery', 'evidence',
      'admissible', 'hearsay', 'privilege', 'precedent', 'statute', 'ordinance', 'regulation', 'decree',
      'verdict', 'judgment', 'ruling', 'acquittal', 'conviction', 'indictment', 'arraignment', 'bail',
      'probation', 'parole', 'restitution', 'forfeiture', 'sanction', 'compliance', 'whistleblower',
      'bribery', 'embezzlement', 'fraud', 'insider', 'laundering', 'kickback', 'collusion', 'perjury',
      'contempt', 'defamation', 'libel', 'slander', 'tort', 'culpable', 'exonerate', 'extradite',
      'immunity', 'amnesty', 'jurisprudence', 'constitutional', 'statutory', 'fiduciary', 'scrutiny',
    ],
  },
];

export const BIOMED_SCI_UNITS: CuratedBookUnit[] = [
  {
    unit: 'Unit 1 · 临床医学与病理诊断',
    words: [
      'pathology', 'etiology', 'prognosis', 'diagnosis', 'symptom', 'syndrome', 'chronic', 'acute',
      'benign', 'malignant', 'metastasis', 'remission', 'relapse', 'lesion', 'inflammation', 'infection',
      'sepsis', 'necrosis', 'fibrosis', 'sclerosis', 'thrombosis', 'embolism', 'ischemia', 'hemorrhage',
      'edema', 'hypertension', 'hypotension', 'arrhythmia', 'anemia', 'leukemia', 'lymphoma', 'carcinoma',
      'sarcoma', 'melanoma', 'biopsy', 'autopsy', 'endoscopy', 'radiology', 'tomography', 'ultrasound',
      'biomarker', 'screening', 'triage', 'palliative', 'prophylaxis', 'therapeutic', 'regimen', 'dosage',
      'placebo', 'efficacy', 'toxicity', 'adverse', 'contraindication', 'comorbidity', 'mortality',
      'morbidity', 'prevalence', 'incidence', 'epidemic', 'pandemic', 'endemic', 'quarantine', 'pathogen',
    ],
  },
  {
    unit: 'Unit 2 · 分子生物学与基因工程',
    words: [
      'genome', 'genomics', 'chromosome', 'allele', 'locus', 'nucleotide', 'codon', 'exon', 'intron',
      'transcription', 'translation', 'replication', 'mutation', 'polymorphism', 'epigenetics', 'methylation',
      'chromatin', 'histone', 'ribosome', 'mitochondria', 'organelle', 'cytoplasm', 'membrane', 'nucleus',
      'mitosis', 'meiosis', 'apoptosis', 'autophagy', 'senescence', 'stem cell', 'differentiation',
      'proliferation', 'homeostasis', 'metabolism', 'catabolism', 'anabolism', 'enzyme', 'catalyst',
      'substrate', 'ligand', 'receptor', 'agonist', 'antagonist', 'kinase', 'peptide', 'polypeptide',
      'amino', 'protein', 'folding', 'chaperone', 'antibody', 'antigen', 'cytokine', 'interferon',
      'lymphocyte', 'macrophage', 'neutrophil', 'immunology', 'vaccine', 'plasmid', 'vector', 'crispr',
      'sequencing', 'cloning', 'recombinant', 'transgenic', 'phenotype', 'genotype', 'hereditary',
    ],
  },
  {
    unit: 'Unit 3 · 神经科学、生理学与药理',
    words: [
      'neuron', 'synapse', 'axon', 'dendrite', 'myelin', 'cortex', 'hippocampus', 'amygdala', 'cerebellum',
      'thalamus', 'hypothalamus', 'brainstem', 'neurotransmitter', 'dopamine', 'serotonin', 'acetylcholine',
      'glutamate', 'plasticity', 'cognition', 'perception', 'circadian', 'endocrine', 'hormone', 'insulin',
      'cortisol', 'adrenaline', 'thyroid', 'pituitary', 'vascular', 'arterial', 'venous', 'capillary',
      'pulmonary', 'respiratory', 'bronchial', 'alveoli', 'hepatic', 'renal', 'gastric', 'intestinal',
      'microbiome', 'flora', 'digestive', 'skeletal', 'muscular', 'cartilage', 'ligament', 'tendon',
      'pharmacology', 'pharmacokinetics', 'bioavailability', 'half-life', 'clearance', 'analgesic',
      'anesthetic', 'antibiotic', 'antiviral', 'antifungal', 'immunosuppressant', 'steroid', 'sedative',
    ],
  },
  {
    unit: 'Unit 4 · 物理、化学与地球气候科学',
    words: [
      'quantum', 'photon', 'electron', 'proton', 'neutron', 'isotope', 'ion', 'plasma', 'quark', 'boson',
      'entanglement', 'superposition', 'relativity', 'spacetime', 'gravity', 'thermodynamics', 'entropy',
      'enthalpy', 'kinetic', 'momentum', 'inertia', 'friction', 'resonance', 'wavelength', 'frequency',
      'amplitude', 'spectrum', 'refraction', 'diffraction', 'interference', 'magnetism', 'conductivity',
      'superconductor', 'semiconductor', 'molecule', 'covalent', 'ionic', 'polymer', 'monomer', 'solvent',
      'solute', 'solution', 'precipitate', 'oxidation', 'reduction', 'alkaline', 'acidic', 'titration',
      'spectroscopy', 'chromatography', 'tectonic', 'seismic', 'volcanic', 'sedimentary', 'metamorphic',
      'glacier', 'permafrost', 'atmosphere', 'stratosphere', 'troposphere', 'ozone', 'aerosol', 'albedo',
      'carbon', 'methane', 'biosphere', 'ecosystem', 'biodiversity', 'extinction', 'photosynthesis',
    ],
  },
  {
    unit: 'Unit 5 · 科研方法、统计学与顶刊论文词',
    words: [
      'hypothesis', 'postulate', 'axiom', 'theorem', 'corollary', 'empirical', 'experimental', 'observational',
      'longitudinal', 'cross-sectional', 'randomized', 'double-blind', 'cohort', 'control', 'confounder',
      'bias', 'artifact', 'outlier', 'variance', 'deviation', 'distribution', 'regression', 'correlation',
      'causation', 'significance', 'confidence', 'interval', 'bayesian', 'stochastic', 'deterministic',
      'parametric', 'nonparametric', 'heuristic', 'simulation', 'calibration', 'validation', 'reproducibility',
      'replicability', 'falsifiable', 'parsimony', 'methodology', 'protocol', 'assay', 'reagent', 'specimen',
      'aliquot', 'centrifuge', 'incubation', 'microscopy', 'fluorescence', 'in vitro', 'in vivo', 'ex vivo',
      'meta-analysis', 'peer review', 'preprint', 'citation', 'monograph', 'taxonomy', 'nomenclature',
    ],
  },
];

/**
 * High-yield curated GRE 3000 Verbal & Logical Nuance core additions
 * (combined with highest-frequency/highest-GRE-yield words from existing `preset-gre` to form a ~2,900-word structured GRE 3000 book)
 */
export const GRE_3000_PRIORITY_CORE: string[] = [
  'abate', 'aberrant', 'abeyance', 'abscond', 'abstemious', 'admonish', 'adulterate', 'aesthetic',
  'aggregate', 'alacrity', 'alleviate', 'amalgamate', 'ambiguous', 'ambivalence', 'ameliorate',
  'anachronism', 'analogous', 'anarchy', 'anomalous', 'antipathy', 'apathy', 'appease', 'apprise',
  'approbation', 'appropriate', 'arduous', 'artless', 'ascetic', 'assiduous', 'assuage', 'attenuate',
  'audacious', 'austere', 'autonomous', 'aver', 'banal', 'belie', 'beneficent', 'bolster', 'bombastic',
  'boorish', 'burgeon', 'burnish', 'buttress', 'cacophonous', 'capricious', 'castigation', 'catalyst',
  'caustic', 'chicanery', 'coagulate', 'coda', 'cogent', 'commensurate', 'compendium', 'complaisant',
  'compliant', 'conciliatory', 'condone', 'confound', 'connoisseur', 'contention', 'contentious',
  'contrite', 'conundrum', 'converge', 'convoluted', 'craven', 'daunt', 'decorum', 'default',
  'deference', 'delineate', 'denigrate', 'deride', 'derivative', 'desiccate', 'desultory', 'deterrent',
  'diatribe', 'dichotomy', 'diffidence', 'diffuse', 'digression', 'dirge', 'disabuse', 'discerning',
  'discordant', 'discredit', 'discrepancy', 'discrete', 'disingenuous', 'disinterested', 'disjointed',
  'dismiss', 'disparage', 'disparate', 'dissemble', 'disseminate', 'dissolution', 'dissonance',
  'distend', 'distill', 'diverge', 'divest', 'document', 'dogmatic', 'dormant', 'dupe', 'ebullient',
  'eclectic', 'efficacy', 'effrontery', 'elegy', 'elicit', 'embellish', 'empirical', 'emulate',
  'endemic', 'enervate', 'engender', 'enhance', 'ephemeral', 'equanimity', 'equivocate', 'erudite',
  'esoteric', 'eulogy', 'euphemism', 'exacerbate', 'exculpate', 'exigency', 'extrapolation', 'facetious',
  'facilitate', 'fallacious', 'fatuous', 'fawning', 'felicitous', 'fervor', 'flag', 'fledgling',
  'flout', 'foment', 'forestall', 'frugality', 'futile', 'gainsay', 'garrulous', 'goad', 'gouge',
  'grandiloquent', 'gregarious', 'guileless', 'gullible', 'harangue', 'homogeneous', 'hyperbole',
  'iconoclastic', 'idolatry', 'immutable', 'impair', 'impassive', 'impede', 'impermeable', 'imperturbable',
  'impervious', 'implacable', 'implicit', 'implode', 'inadvertently', 'inchoate', 'incongruity',
  'inconsequential', 'incorporate', 'indeterminate', 'indigence', 'indolent', 'inert', 'ingenuous',
  'inherent', 'innocuous', 'insensible', 'insinuate', 'insipid', 'insularity', 'intractable',
  'intransigence', 'inundate', 'inured', 'invective', 'irascible', 'irresolute', 'itinerary', 'laconic',
  'lassitude', 'latent', 'laud', 'lethargic', 'levee', 'levity', 'log', 'loquacious', 'lucid',
  'luminous', 'magnanimity', 'malingerer', 'malleable', 'maverick', 'mendacious', 'metamorphosis',
  'meticulous', 'misanthrope', 'mitigate', 'mollify', 'morose', 'mundane', 'negate', 'neophyte',
  'obdurate', 'obsequious', 'obviate', 'occlude', 'officious', 'onerous', 'opprobrium', 'oscillate',
  'ostentatious', 'paragon', 'partisan', 'pathological', 'paucity', 'pedantic', 'pellucid', 'penchant',
  'penury', 'perennial', 'perfidious', 'perfunctory', 'permeable', 'pervasive', 'phlegmatic', 'piety',
  'placate', 'plasticity', 'platitude', 'plethora', 'plummet', 'porous', 'pragmatic', 'preamble',
  'precarious', 'precipitate', 'precursor', 'presumptuous', 'prevaricate', 'pristine', 'probity',
  'problematic', 'prodigal', 'profound', 'prohibitive', 'proliferate', 'propensity', 'propitiate',
  'propriety', 'proscribe', 'pungent', 'qualified', 'quibble', 'quiescent', 'rarefied', 'recalcitrant',
  'recant', 'recluse', 'recondite', 'refractory', 'refute', 'relegate', 'reproach', 'reprobate',
  'repudiate', 'rescind', 'resolution', 'resolve', 'reticent', 'reverent', 'sage', 'salubrious',
  'sanction', 'satiate', 'saturate', 'savor', 'secrete', 'shard', 'skeptic', 'solicitous', 'soporific',
  'specious', 'spectrum', 'sporadic', 'stigma', 'stint', 'stipulate', 'stolid', 'striated', 'strut',
  'subpoena', 'subside', 'substantiate', 'supersede', 'supposition', 'tacit', 'tangential', 'tenuous',
  'tirade', 'torpor', 'tortuous', 'tractable', 'transgression', 'truculence', 'vacillate', 'venerate',
  'veracious', 'verbose', 'viable', 'viscous', 'vituperative', 'volatile', 'warranted', 'wary',
  'welter', 'whimsical', 'zealot',
];
