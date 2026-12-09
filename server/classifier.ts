import { Type } from '@google/genai';
import { createGeminiClient, GEMINI_OCR_MODEL, isGeminiConfigured } from './geminiConfig.ts';
import type { ParsedQuestionItem } from './parser.ts';

export interface DetectedPaperMetadata {
  suggestedTitle: string;
  detectedYear: string | null;
  detectedLanguage: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
  detectedSections: string[];
  totalQuestions: number;
}

export interface ClassifiedQuestionDraft extends ParsedQuestionItem {
  detectedSubject: string; // 'Unclassified' when confidence is too low
  detectedChapter: string | null; // null when chapter cannot be reliably identified
  language: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
  classificationConfidence: number; // 0 to 1
  classificationStatus: 'auto' | 'manual' | 'unclassified';
  classificationReason: string;
}

export interface SubjectBreakdownItem {
  subjectName: string;
  count: number;
  chapters: Array<{ chapterName: string; count: number }>;
}

interface ChapterRule {
  name: string;
  patterns: RegExp[];
}

interface SubjectRule {
  name: string;
  code: string;
  sectionPatterns: RegExp[];
  strongPatterns: RegExp[];
  weakPatterns: RegExp[];
  chapters: ChapterRule[];
}

const SUBJECT_RULES: SubjectRule[] = [
  {
    name: 'Physics',
    code: 'PHY',
    sectionPatterns: [/\bphysics\b/i, /भौतिक\s*विज्ञान/i, /भौतिकी/i],
    strongPatterns: [
      /\b(?:newton(?:'s)?|velocity|acceleration|momentum|kinetic energy|potential energy|gravitational|ohm(?:'s)?\s*law|resistance|capacitance|inductance|magnetic\s+field|electric\s+field|coulomb|ampere|voltmeter|ammeter|refraction|reflection|focal\s+length|concave\s+lens|convex\s+lens|snell|wavelength|frequency|doppler|thermodynamics|entropy|carnot|projectile|torque|angular\s+momentum|pendulum|si\s+unit\s+of|faraday|kirchhoff|photoelectric|bohr|semiconductor|diode|transistor)\b/i,
      /\b\d+\s*(?:m\/s\^?2|m\/s|km\/h|N\/m|ohm|Ω|joule|watt|hertz|Hz|tesla|weber|volt|ampere)\b/i,
      /(?:न्यूटन|वेग|त्वरण|संवेग|गतिज\s*ऊर्जा|स्थितिज\s*ऊर्जा|गुरुत्वाकर्षण|ओम\s*का\s*नियम|प्रतिरोध|विद्युत\s*धारा|चुंबकीय\s*क्षेत्र|अपवर्तन|परावर्तन|लेंस|दर्पण|तरंगदैर्घ्य|आवृत्ति|ऊष्मागतिकी|बल\s*का\s*(?:SI\s*)?मात्रक|प्रकाश\s*वर्ष|ध्वनि\s*तरंग)/i,
    ],
    weakPatterns: [
      /\b(?:force|mass|gravity|circuit|current|voltage|lens|mirror|prism|light|sound|heat|pressure|friction|work|power|energy|charge|electron|photon|motion|speed)\b/i,
      /(?:बल|द्रव्यमान|प्रकाश|ऊष्मा|दाब|घर्षण|कार्य|ऊर्जा|आवेश|गति)/i,
    ],
    chapters: [
      {
        name: 'Mechanics & Motion',
        patterns: [/\b(?:newton|velocity|acceleration|momentum|friction|projectile|gravity|gravitational|torque|pendulum|force|inertia|kinetic|potential energy)\b/i, /(?:न्यूटन|वेग|त्वरण|संवेग|गुरुत्वाकर्षण|घर्षण|बल|जड़त्व|गति)/i],
      },
      {
        name: 'Electricity & Magnetism',
        patterns: [/\b(?:ohm|resistance|circuit|current|voltage|coulomb|ampere|magnetic|faraday|kirchhoff|capacitance|inductance|electric\s+field|voltmeter|ammeter)\b/i, /(?:ओम|प्रतिरोध|विद्युत|चुंबकीय|धारा|आवेश|वोल्ट)/i],
      },
      {
        name: 'Optics & Light',
        patterns: [/\b(?:refraction|reflection|lens|mirror|focal|prism|snell|diffraction|interference|optical|light|myopia|hypermetropia)\b/i, /(?:अपवर्तन|परावर्तन|लेंस|दर्पण|प्रकाश|प्रिज्म)/i],
      },
      {
        name: 'Thermodynamics & Heat',
        patterns: [/\b(?:thermodynamics|entropy|carnot|isothermal|adiabatic|specific\s+heat|latent\s+heat|kelvin|conduction|convection|radiation)\b/i, /(?:ऊष्मागतिकी|ऊष्मा|तापमान|केल्विन)/i],
      },
      {
        name: 'Waves & Modern Physics',
        patterns: [/\b(?:wavelength|frequency|doppler|sound\s+wave|photoelectric|semiconductor|diode|nuclear|radioactiv|isotope|x-ray|photon)\b/i, /(?:तरंगदैर्घ्य|आवृत्ति|ध्वनि|नाभिकीय|अर्धचालक)/i],
      },
    ],
  },
  {
    name: 'Chemistry',
    code: 'CHEM',
    sectionPatterns: [/\bchemistry\b/i, /रसायन\s*विज्ञान/i, /रसायन/i],
    strongPatterns: [
      /\b(?:atomic\s+number|mass\s+number|valency|covalent\s+bond|ionic\s+bond|periodic\s+table|molarity|molality|avogadro|ph\s+(?:value|of)|acidic|alkaline|neutralization|oxidation|reduction|redox|catalyst|hydrocarbon|alkane|alkene|alkyne|isomer|polymer|allotrope|electrolysis|galvanization|baking\s+soda|washing\s+soda|plaster\s+of\s+paris|bleaching\s+powder|noble\s+gas|halogen|lanthanide|chemical\s+formula|stoichiometry|enthalpy|gibbs)\b/i,
      /\b(?:H2SO4|H2O|CO2|NaCl|NaOH|NaHCO3|Na2CO3|CaCO3|HCl|HNO3|NH3|CH4|C2H5OH|KMnO4|Fe2O3|H₂SO₄|CO₂|H₂O)\b/,
      /(?:परमाणु\s*क्रमांक|संयोजकता|आवर्त\s*सारणी|अम्ल|क्षार|लवण|रासायनिक\s*सूत्र|ऑक्सीकरण|अपचयन|उत्प्रेरक|हाइड्रोकार्बन|बहुलक|अपरूप|धावन\s*सोडा|बेकिंग\s*सोडा|प्लास्टर\s*ऑफ\s*पेरिस|अक्रिय\s*गैस|पीएच\s*मान)/i,
    ],
    weakPatterns: [
      /\b(?:acid|base|salt|atom|molecule|element|compound|mixture|alloy|metal|non-metal|chemical|reaction|solution|pH|carbon|hydrogen|oxygen|nitrogen|sodium|chlorine|sulphur|sulfuric)\b/i,
      /(?:परमाणु|अणु|तत्व|यौगिक|मिश्रण|मिश्रधातु|धातु|रासायनिक|विलयन)/i,
    ],
    chapters: [
      {
        name: 'Acids, Bases & Salts',
        patterns: [/\b(?:acid|base|salt|pH|litmus|neutralization|baking\s+soda|washing\s+soda|bleaching\s+powder|plaster\s+of\s+paris|HCl|H2SO4|NaOH|NaHCO3)\b/i, /(?:अम्ल|क्षार|लवण|लिटमस|बेकिंग\s*सोडा|धावन\s*सोडा|पीएच)/i],
      },
      {
        name: 'Atomic Structure & Periodic Table',
        patterns: [/\b(?:atomic\s+number|periodic\s+table|valency|orbital|quantum\s+number|isotope|isobar|noble\s+gas|halogen|mendeleev|covalent|ionic\s+bond)\b/i, /(?:परमाणु\s*क्रमांक|आवर्त\s*सारणी|संयोजकता|अक्रिय\s*गैस)/i],
      },
      {
        name: 'Organic Chemistry',
        patterns: [/\b(?:hydrocarbon|alkane|alkene|alkyne|isomer|polymer|benzene|ethanol|methanol|carboxylic|aldehyde|ketone|ester|CH4|C2H5OH|iupac)\b/i, /(?:हाइड्रोकार्बन|बहुलक|कार्बनिक|एल्केन|बेंजीन)/i],
      },
      {
        name: 'Chemical Reactions & Metallurgy',
        patterns: [/\b(?:oxidation|reduction|redox|catalyst|electrolysis|alloy|ore|bauxite|hematite|galvanization|corrosion|molarity|avogadro)\b/i, /(?:ऑक्सीकरण|अपचयन|उत्प्रेरक|अयस्क|मिश्रधातु)/i],
      },
    ],
  },
  {
    name: 'Biology',
    code: 'BIO',
    sectionPatterns: [/\bbiology\b/i, /\bbotany\b/i, /\bzoology\b/i, /जीव\s*विज्ञान/i],
    strongPatterns: [
      /\b(?:mitochondria|ribosome|chloroplast|lysosome|nucleus|cytoplasm|endoplasmic|photosynthesis|cellular\s+respiration|atp|dna|rna|chromosome|mitosis|meiosis|mendel|hemoglobin|haemoglobin|platelet|erythrocyte|leukocyte|nephron|neuron|synapse|hormone|insulin|thyroid|pituitary|enzyme|digestive|xylem|phloem|stomata|pollination|ecosystem|biodiversity|food\s+chain|vaccine|antibiotic|virus|bacteria|protozoa|fungi|vitamin|scurvy|rickets|beriberi|malaria|dengue)\b/i,
      /(?:माइटोकॉन्ड्रिया|कोशिका|प्रकाश\s*संश्लेषण|क्लोरोफिल|डीएनए|गुणसूत्र|हीमोग्लोबिन|इंसुलिन|हार्मोन|एंजाइम|पाचन|जाइलम|फ्लोएम|पारिस्थितिकी|विटामिन|जीवाणु|विषाणु|रक्त\s*समूह|हृदय|मस्तिष्क|वृक्क)/i,
    ],
    weakPatterns: [
      /\b(?:cell|organ|tissue|blood|heart|lung|kidney|brain|liver|plant|animal|species|gene|protein|carbohydrate|disease|deficiency|respiration|digestion|skeleton|bone)\b/i,
      /(?:ऊतक|रक्त|पौध|जीव|रोग|कमी\s*से|प्रोटीन|हड्डी)/i,
    ],
    chapters: [
      {
        name: 'Cell Biology & Genetics',
        patterns: [/\b(?:mitochondria|ribosome|lysosome|chloroplast|cell|nucleus|dna|rna|chromosome|mitosis|meiosis|gene|mendel)\b/i, /(?:कोशिका|माइटोकॉन्ड्रिया|डीएनए|गुणसूत्र|जीन)/i],
      },
      {
        name: 'Human Physiology & Nutrition',
        patterns: [/\b(?:heart|blood|hemoglobin|haemoglobin|kidney|nephron|brain|neuron|hormone|insulin|thyroid|pituitary|enzyme|digestive|vitamin|scurvy|rickets|beriberi|bone|liver)\b/i, /(?:हृदय|रक्त|हीमोग्लोबिन|इंसुलिन|हार्मोन|पाचन|विटामिन|मस्तिष्क|वृक्क)/i],
      },
      {
        name: 'Plant Biology & Ecology',
        patterns: [/\b(?:photosynthesis|chlorophyll|xylem|phloem|stomata|pollination|botany|ecosystem|biodiversity|food\s+chain|transpiration)\b/i, /(?:प्रकाश\s*संश्लेषण|क्लोरोफिल|जाइलम|फ्लोएम|पारिस्थितिकी)/i],
      },
      {
        name: 'Microorganisms & Diseases',
        patterns: [/\b(?:virus|bacteria|protozoa|fungi|malaria|dengue|tuberculosis|vaccine|antibiotic|pathogen|disease)\b/i, /(?:जीवाणु|विषाणु|मलेरिया|टीका|रोग)/i],
      },
    ],
  },
  {
    name: 'Mathematics',
    code: 'MATH',
    sectionPatterns: [/\bmathematics\b/i, /\bmaths?\b/i, /\bquantitative\s+aptitude\b/i, /गणित/i],
    strongPatterns: [
      /\b(?:quadratic\s+equation|polynomial|derivative|integral|integration|differentiation|determinant|matrix|matrices|eigenvalue|trigonometry|pythagoras|hypotenuse|parabola|ellipse|hyperbola|logarithm|permutation|combination|probability|arithmetic\s+progression|geometric\s+progression|lcm|hcf|compound\s+interest|simple\s+interest|mensuration|circumference|cylinder|cone|sphere|isosceles|equilateral|prime\s+number|rational\s+number|irrational\s+number|factorize|roots\s+of\s+the\s+equation|solve\s+for\s+x)\b/i,
      /(?:\bsin\s*[θ(0-9]|\bcos\s*[θ(0-9]|\btan\s*[θ(0-9]|∫|∑|√\d|x\^2|x²|dy\/dx|lim\s+x|log_?\d|πr)/i,
      /(?:द्विघात\s*समीकरण|समाकलन|अवकलन|त्रिकोणमिति|पाइथागोरस|प्रायिकता|चक्रवृद्धि\s*ब्याज|साधारण\s*ब्याज|लघुत्तम|महत्तम|क्षेत्रफल|परिमाप|आयतन|समबाहु|समद्विबाहु|अभाज्य\s*संख्या|औसत|प्रतिशत|अनुपात)/i,
    ],
    weakPatterns: [
      /\b(?:equation|angle|triangle|circle|radius|diameter|area|volume|perimeter|ratio|proportion|percentage|average|profit|loss|discount|fraction|decimal|integer|square\s+root|cube\s+root|sum\s+of|value\s+of\s+x|find\s+x)\b/i,
      /(?:समीकरण|कोण|त्रिभुज|वृत्त|त्रिज्या|लाभ|हानि|वर्गमूल|संख्या)/i,
    ],
    chapters: [
      {
        name: 'Algebra & Equations',
        patterns: [/\b(?:quadratic|polynomial|roots|factorize|x\^2|x²|logarithm|matrix|determinant|arithmetic\s+progression|geometric\s+progression|solve\s+for\s+x)\b/i, /(?:द्विघात|समीकरण|बहुपद|बीजगणित)/i],
      },
      {
        name: 'Geometry & Mensuration',
        patterns: [/\b(?:triangle|circle|radius|diameter|circumference|area|volume|perimeter|cylinder|cone|sphere|hypotenuse|pythagoras|isosceles|equilateral|angle|polygon)\b/i, /(?:त्रिभुज|वृत्त|त्रिज्या|क्षेत्रफल|परिमाप|आयतन|कोण|पाइथागोरस)/i],
      },
      {
        name: 'Trigonometry & Calculus',
        patterns: [/\b(?:sin|cos|tan|cosec|sec|cot|trigonometry|derivative|integral|integration|differentiation|dy\/dx|lim\s+x|∫)\b/i, /(?:त्रिकोणमिति|समाकलन|अवकलन)/i],
      },
      {
        name: 'Arithmetic & Number System',
        patterns: [/\b(?:percentage|profit|loss|compound\s+interest|simple\s+interest|ratio|proportion|average|lcm|hcf|prime\s+number|fraction|time\s+and\s+work)\b/i, /(?:प्रतिशत|लाभ|हानि|ब्याज|अनुपात|औसत|अभाज्य|लघुत्तम|महत्तम)/i],
      },
      {
        name: 'Probability & Statistics',
        patterns: [/\b(?:probability|permutation|combination|mean|median|mode|standard\s+deviation|variance|dice|cards)\b/i, /(?:प्रायिकता|माध्य|माध्यिका|बहुलक)/i],
      },
    ],
  },
  {
    name: 'Indian Polity',
    code: 'POL',
    sectionPatterns: [/\b(?:indian\s+)?polity\b/i, /\bconstitution\b/i, /\bcivics\b/i, /राजव्यवस्था/i, /संविधान/i],
    strongPatterns: [
      /\b(?:constitution\s+of\s+india|indian\s+constitution|fundamental\s+rights|fundamental\s+duties|directive\s+principles|dpsp|preamble|lok\s+sabha|rajya\s+sabha|parliament|supreme\s+court|high\s+court|president\s+of\s+india|prime\s+minister|governor|attorney\s+general|election\s+commission|comptroller\s+and\s+auditor|finance\s+commission|panchayati\s+raj|constitutional\s+amendment|article\s+\d+|schedule\s+\d+|writ\s+of|habeas\s+corpus|mandamus|money\s+bill|constituent\s+assembly|niti\s+aayog)\b/i,
      /(?:भारतीय\s*संविधान|संविधान|मौलिक\s*अधिकार|मौलिक\s*कर्तव्य|नीति\s*निदेशक|प्रस्तावना|लोकसभा|राज्यसभा|संसद|सर्वोच्च\s*न्यायालय|उच्च\s*न्यायालय|राष्ट्रपति|राज्यपाल|निर्वाचन\s*आयोग|पंचायती\s*राज|संविधान\s*संशोधन|अनुच्छेद\s*\d+|अनुसूची|धन\s*विधेयक|संविधान\s*सभा)/i,
    ],
    weakPatterns: [
      /\b(?:amendment|legislature|judiciary|executive|federalism|citizenship|impeachment|ordinance|quorum|speaker|cabinet|bill)\b/i,
      /(?:विधायिका|कार्यपालिका|न्यायपालिका|नागरिकता|अध्यादेश|महाभियोग)/i,
    ],
    chapters: [
      {
        name: 'Constitution & Fundamental Rights',
        patterns: [/\b(?:preamble|fundamental\s+rights|fundamental\s+duties|directive\s+principles|dpsp|constituent\s+assembly|citizenship|habeas\s+corpus|writ|article\s+(?:1[2-9]|2\d|3[0-5]))\b/i, /(?:प्रस्तावना|मौलिक\s*अधिकार|मौलिक\s*कर्तव्य|नीति\s*निदेशक|संविधान\s*सभा|नागरिकता)/i],
      },
      {
        name: 'Parliament & Executive',
        patterns: [/\b(?:lok\s+sabha|rajya\s+sabha|parliament|president|prime\s+minister|governor|money\s+bill|ordinance|impeachment|speaker|cabinet)\b/i, /(?:लोकसभा|राज्यसभा|संसद|राष्ट्रपति|प्रधानमंत्री|राज्यपाल|धन\s*विधेयक|अध्यादेश)/i],
      },
      {
        name: 'Judiciary & Constitutional Bodies',
        patterns: [/\b(?:supreme\s+court|high\s+court|judiciary|election\s+commission|attorney\s+general|finance\s+commission|comptroller|panchayati\s+raj|amendment)\b/i, /(?:सर्वोच्च\s*न्यायालय|उच्च\s*न्यायालय|निर्वाचन\s*आयोग|पंचायती\s*राज|संशोधन)/i],
      },
    ],
  },
  {
    name: 'History',
    code: 'HIS',
    sectionPatterns: [/\b(?:indian\s+|modern\s+|ancient\s+|medieval\s+|world\s+)?history\b/i, /इतिहास/i],
    strongPatterns: [
      /\b(?:indus\s+valley|harappa|mohenjo|vedic|maurya|ashoka|gupta\s+empire|mughal|akbar|babur|aurangzeb|delhi\s+sultanate|chola|vijayanagara|battle\s+of\s+plassey|battle\s+of\s+buxar|battle\s+of\s+panipat|revolt\s+of\s+1857|indian\s+national\s+congress|mahatma\s+gandhi|non-cooperation|civil\s+disobedience|quit\s+india|dandi\s+march|jallianwala|subhas\s+chandra\s+bose|bhagat\s+singh|viceroy|governor\s+general|swadeshi|partition\s+of\s+bengal|simon\s+commission|cabinet\s+mission|buddhism|jainism|gautama\s+buddha|mahavira)\b/i,
      /(?:सिंधु\s*घाटी|हड़प्पा|मोहनजोदड़ो|वैदिक|मौर्य|अशोक|गुप्त\s*वंश|मुगल|अकबर|बाबर|दिल्ली\s*सल्तनत|प्लासी\s*का\s*युद्ध|बक्सर\s*का\s*युद्ध|पानीपत|1857\s*की\s*क्रांति|महात्मा\s*गांधी|असहयोग\s*आंदोलन|सविनय\s*अवज्ञा|भारत\s*छोड़ो|दांडी\s*मार्च|जलियांवाला|सुभाष\s*चंद्र\s*बोस|भगत\s*सिंह|बंगाल\s*विभाजन|गौतम\s*बुद्ध|महावीर)/i,
    ],
    weakPatterns: [
      /\b(?:dynasty|emperor|kingdom|treaty|revolt|movement|freedom\s+struggle|colonial|british\s+rule|inscription|chronicle|ancient|medieval)\b/i,
      /(?:वंश|सम्राट|साम्राज्य|संधि|क्रांति|आंदोलन|अभिलेख|प्राचीन|मध्यकालीन)/i,
    ],
    chapters: [
      {
        name: 'Ancient & Medieval History',
        patterns: [/\b(?:harappa|indus|vedic|maurya|ashoka|gupta|buddha|mahavira|mughal|akbar|babur|sultanate|chola|vijayanagara|panipat)\b/i, /(?:हड़प्पा|सिंधु|वैदिक|मौर्य|अशोक|गुप्त|बुद्ध|महावीर|मुगल|अकबर|सल्तनत)/i],
      },
      {
        name: 'Modern History & Freedom Struggle',
        patterns: [/\b(?:1857|plassey|buxar|gandhi|congress|quit\s+india|dandi|jallianwala|non-cooperation|civil\s+disobedience|bose|bhagat\s+singh|swadeshi|simon\s+commission|viceroy)\b/i, /(?:1857|प्लासी|गांधी|कांग्रेस|भारत\s*छोड़ो|दांडी|जलियांवाला|असहयोग|बोस|भगत\s*सिंह)/i],
      },
    ],
  },
  {
    name: 'Geography',
    code: 'GEO',
    sectionPatterns: [/\b(?:indian\s+|world\s+|physical\s+)?geography\b/i, /भूगोल/i],
    strongPatterns: [
      /\b(?:tropic\s+of\s+cancer|equator|latitude|longitude|monsoon|himalaya|western\s+ghats|eastern\s+ghats|deccan\s+plateau|ganga|brahmaputra|godavari|narmada|tapi|kaveri|indus\s+river|tributary|estuary|river\s+delta|sundarbans\s+delta|alluvial\s+soil|black\s+soil|laterite|troposphere|stratosphere|ozone\s+layer|earthquake|volcano|tectonic|igneous|sedimentary|metamorphic|national\s+park|biosphere\s+reserve|kharif|rabi|strait\s+of|peninsula|archipelago|isotherm|cyclone)\b/i,
      /(?:कर्क\s*रेखा|भूमध्य\s*रेखा|अक्षांश|देशांतर|मानसून|हिमालय|पश्चिमी\s*घाट|दक्कन|गंगा|ब्रह्मपुत्र|गोदावरी|नर्मदा|सहायक\s*नदी|जलोढ़\s*मिट्टी|काली\s*मिट्टी|क्षोभमंडल|समतापमंडल|ओजोन\s*परत|भूकंप|ज्वालामुखी|राष्ट्रीय\s*उद्यान|खरीफ|रबी|जलडमरूमध्य|प्रायद्वीप)/i,
    ],
    weakPatterns: [
      /\b(?:river|mountain|plateau|climate|soil|forest|ocean|desert|glacier|valley|pass|dam|continent|atmosphere|delta)\b/i,
      /(?:नदी|पर्वत|पठार|जलवायु|मिट्टी|वन|महासागर|मरुस्थल|दर्रा|बांध|वायुमंडल)/i,
    ],
    chapters: [
      {
        name: 'Indian Geography & Rivers',
        patterns: [/\b(?:himalaya|ghats|deccan|ganga|brahmaputra|godavari|narmada|kaveri|tributary|monsoon|kharif|rabi|alluvial|black\s+soil|national\s+park)\b/i, /(?:हिमालय|गंगा|ब्रह्मपुत्र|गोदावरी|नर्मदा|मानसून|खरीफ|रबी|मिट्टी|राष्ट्रीय\s*उद्यान)/i],
      },
      {
        name: 'Physical Geography & Atmosphere',
        patterns: [/\b(?:latitude|longitude|equator|tropic\s+of\s+cancer|troposphere|stratosphere|ozone|earthquake|volcano|tectonic|igneous|sedimentary|metamorphic|cyclone)\b/i, /(?:अक्षांश|देशांतर|कर्क\s*रेखा|क्षोभमंडल|समतापमंडल|ओजोन|भूकंप|ज्वालामुखी)/i],
      },
    ],
  },
  {
    name: 'Economics',
    code: 'ECO',
    sectionPatterns: [/\beconomics\b/i, /\beconomy\b/i, /अर्थशास्त्र/i, /अर्थव्यवस्था/i],
    strongPatterns: [
      /\b(?:gdp|gnp|nnp|national\s+income|inflation|deflation|stagflation|repo\s+rate|reverse\s+repo|crr|slr|rbi|reserve\s+bank|monetary\s+policy|fiscal\s+policy|fiscal\s+deficit|gst|goods\s+and\s+services\s+tax|five\s+year\s+plan|balance\s+of\s+payments|demand\s+and\s+supply|elasticity|monopoly|oligopoly|poverty\s+line|unemployment|sebi|nabard|imf|world\s+bank|wto|disinvestment|subsidy)\b/i,
      /(?:सकल\s*घरेलू\s*उत्पाद|राष्ट्रीय\s*आय|मुद्रास्फीति|रेपो\s*दर|भारतीय\s*रिजर्व\s*बैंक|मौद्रिक\s*नीति|राजकोषीय\s*नीति|राजकोषीय\s*घाटा|पंचवर्षीय\s*योजना|मांग\s*और\s*आपूर्ति|बेरोजगारी|जीएसटी)/i,
    ],
    weakPatterns: [
      /\b(?:budget|tax|bank|currency|market|export|import|trade|credit|capital|revenue|expenditure|gdp|tariff)\b/i,
      /(?:बजट|कर|बैंक|मुद्रा|बाजार|निर्यात|आयात|व्यापार|राजस्व)/i,
    ],
    chapters: [
      {
        name: 'Banking & Monetary Policy',
        patterns: [/\b(?:rbi|reserve\s+bank|repo|crr|slr|monetary\s+policy|inflation|deflation|sebi|nabard|bank)\b/i, /(?:रिजर्व\s*बैंक|रेपो|मौद्रिक\s*नीति|मुद्रास्फीति|बैंक)/i],
      },
      {
        name: 'Macroeconomics & Public Finance',
        patterns: [/\b(?:gdp|gnp|national\s+income|fiscal\s+policy|fiscal\s+deficit|gst|budget|five\s+year\s+plan|balance\s+of\s+payments)\b/i, /(?:सकल\s*घरेलू\s*उत्पाद|राष्ट्रीय\s*आय|राजकोषीय|बजट|पंचवर्षीय|जीएसटी)/i],
      },
    ],
  },
  {
    name: 'Computer Science',
    code: 'CS',
    sectionPatterns: [/\bcomputer(?:\s+science|\s+awareness|\s+knowledge)?\b/i, /\binformation\s+technology\b/i, /कंप्यूटर/i],
    strongPatterns: [
      /\b(?:cpu|ram|rom|cache\s+memory|operating\s+system|kernel|compiler|interpreter|algorithm|data\s+structure|binary\s+tree|linked\s+list|stack|queue|sql|rdbms|primary\s+key|foreign\s+key|normalization|tcp\/ip|http|https|dns|ip\s+address|osi\s+model|firewall|encryption|malware|phishing|html|css|javascript|python|boolean\s+algebra|logic\s+gate|ascii|unicode|byte|kilobyte|gigabyte|bandwidth|router|switch)\b/i,
      /(?:कंप्यूटर|प्रोसेसर|ऑपरेटिंग\s*सिस्टम|कंपाइलर|इंटरप्रेटर|एल्गोरिदम|डेटाबेस|नेटवर्किंग|फायरवॉल|मैलवेयर|बाइनरी|हार्डवेयर|सॉफ्टवेयर)/i,
    ],
    weakPatterns: [
      /\b(?:hardware|software|memory|storage|network|internet|server|browser|database|protocol|binary|bit|keyboard|printer)\b/i,
    ],
    chapters: [
      {
        name: 'Computer Fundamentals & OS',
        patterns: [/\b(?:cpu|ram|rom|cache|operating\s+system|kernel|compiler|interpreter|hardware|software|ascii|byte|logic\s+gate)\b/i, /(?:ऑपरेटिंग\s*सिस्टम|हार्डवेयर|सॉफ्टवेयर|कंपाइलर|मेमोरी)/i],
      },
      {
        name: 'Networking & Security',
        patterns: [/\b(?:tcp\/ip|http|https|dns|ip\s+address|osi|firewall|encryption|malware|phishing|router|switch|protocol|bandwidth)\b/i, /(?:नेटवर्किंग|फायरवॉल|मैलवेयर|इंटरनेट)/i],
      },
      {
        name: 'Databases & Programming',
        patterns: [/\b(?:sql|rdbms|primary\s+key|foreign\s+key|normalization|algorithm|data\s+structure|binary\s+tree|linked\s+list|html|javascript|python)\b/i, /(?:डेटाबेस|एल्गोरिदम)/i],
      },
    ],
  },
  {
    name: 'General English',
    code: 'ENG',
    sectionPatterns: [/\b(?:general\s+)?english(?:\s+language|\s+comprehension)?\b/i, /अंग्रेजी/i],
    strongPatterns: [
      /\b(?:synonym\s+of|antonym\s+of|idiom|phrase\s+means|one\s+word\s+substitution|passive\s+voice|active\s+voice|indirect\s+speech|direct\s+speech|correctly\s+spelt|misspelt|grammatically\s+correct|fill\s+in\s+the\s+blank|spot\s+the\s+error|preposition|conjunction|adjective|adverb|tense|participle|figure\s+of\s+speech|metaphor|simile)\b/i,
    ],
    weakPatterns: [
      /\b(?:grammar|vocabulary|sentence|pronoun|noun|verb|spelling|comprehension|passage)\b/i,
    ],
    chapters: [
      {
        name: 'Grammar & Usage',
        patterns: [/\b(?:passive\s+voice|active\s+voice|indirect\s+speech|direct\s+speech|preposition|conjunction|tense|spot\s+the\s+error|grammatically|fill\s+in\s+the\s+blank)\b/i],
      },
      {
        name: 'Vocabulary & Idioms',
        patterns: [/\b(?:synonym|antonym|idiom|phrase|one\s+word\s+substitution|spelt|misspelt|spelling|metaphor|simile)\b/i],
      },
    ],
  },
  {
    name: 'Hindi',
    code: 'HIN',
    sectionPatterns: [/\b(?:general\s+)?hindi(?:\s+language)?\b/i, /(?:सामान्य\s*)?हिंदी/i, /हिन्दी/i],
    strongPatterns: [
      /(?:संधि\s*विच्छेद|समास|तत्सम|तद्भव|पर्यायवाची|विलोम\s*शब्द|मुहावरे|लोकोक्ति|अलंकार|रस\s*के|छंद|उपसर्ग|प्रत्यय|संज्ञा|सर्वनाम|विशेषण|क्रियाविशेषण|कारक|वर्तनी\s*शुद्ध|वाक्यांश\s*के\s*लिए\s*एक\s*शब्द)/i,
    ],
    weakPatterns: [/(?:व्याकरण|शब्द\s*का\s*अर्थ|शुद्ध\s*वाक्य|वाच्य)/i],
    chapters: [
      {
        name: 'हिंदी व्याकरण',
        patterns: [/(?:संधि|समास|उपसर्ग|प्रत्यय|संज्ञा|सर्वनाम|विशेषण|कारक|अलंकार|रस|छंद|व्याकरण)/i],
      },
      {
        name: 'शब्दकोश एवं मुहावरे',
        patterns: [/(?:पर्यायवाची|विलोम|तत्सम|तद्भव|मुहावरे|लोकोक्ति|वाक्यांश|वर्तनी)/i],
      },
    ],
  },
  {
    name: 'Reasoning',
    code: 'RSN',
    sectionPatterns: [/\b(?:logical\s+|verbal\s+)?reasoning\b/i, /\bgeneral\s+intelligence\b/i, /तर्कशक्ति/i],
    strongPatterns: [
      /\b(?:coded\s+as|coding|odd\s+one\s+out|missing\s+number\s+in\s+the\s+series|next\s+term\s+in\s+the\s+series|syllogism|blood\s+relation|pointing\s+to\s+a\s+photograph|mirror\s+image|water\s+image|venn\s+diagram|seating\s+arrangement|facing\s+north|turns\s+right|turns\s+left|analogy|statement\s+and\s+conclusion)\b/i,
      /(?:कूट\s*भाषा|श्रृंखला\s*में\s*अगला|विषम\s*चुनिए|रक्त\s*संबंध|दिशा\s*परीक्षण|कथन\s*और\s*निष्कर्ष|वेन\s*आरेख|बैठक\s*व्यवस्था)/i,
    ],
    weakPatterns: [/\b(?:series|sequence|pattern|puzzle|direction|clockwise|anticlockwise)\b/i],
    chapters: [
      {
        name: 'Series, Coding & Analogy',
        patterns: [/\b(?:coded\s+as|coding|series|odd\s+one\s+out|analogy|missing\s+number)\b/i, /(?:कूट|श्रृंखला|विषम)/i],
      },
      {
        name: 'Blood Relations, Direction & Syllogism',
        patterns: [/\b(?:blood\s+relation|photograph|syllogism|statement\s+and\s+conclusion|seating|facing\s+north|turns\s+right|venn\s+diagram)\b/i, /(?:रक्त\s*संबंध|दिशा|कथन\s*और\s*निष्कर्ष|वेन)/i],
      },
    ],
  },
];

export function detectTextLanguage(text: string): 'English' | 'Hindi' | 'Bilingual (Hindi + English)' {
  const devanagariMatches = text.match(/[\u0900-\u097F]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  const devCount = devanagariMatches.length;
  const latCount = latinMatches.length;

  if (devCount === 0 && latCount === 0) return 'English';
  if (devCount >= 12 && latCount >= 20) {
    const ratio = devCount / (devCount + latCount);
    if (ratio >= 0.05 && ratio <= 0.95) {
      return 'Bilingual (Hindi + English)';
    }
  }
  return devCount > latCount ? 'Hindi' : 'English';
}

export function detectPaperMetadata(
  rawText: string,
  fileName?: string | null,
  questions?: ParsedQuestionItem[]
): DetectedPaperMetadata {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const qStartRegex = /^(?:Q(?:uestion)?\.?\s*|प्रश्न\s*(?:सं\.?)?\s*)?\d{1,4}\s*[.):\-–—]\s*/i;
  const skipHeaderRegex =
    /^(?:time\s*[:\-]|max(?:imum)?\s*marks|total\s*marks|instructions|note\s*[:\-]|all\s+questions|page\s+\d+|---|\*{2,}|section\s|part\s)/i;

  let suggestedTitle = '';
  const headerCandidates: string[] = [];
  for (const line of lines.slice(0, 12)) {
    if (qStartRegex.test(line)) break;
    if (skipHeaderRegex.test(line)) continue;
    if (line.length < 4 || line.length > 110) continue;
    headerCandidates.push(line.replace(/^#+\s*/, '').replace(/^\*+|\*+$/g, '').trim());
    if (headerCandidates.length >= 2) break;
  }

  if (headerCandidates.length > 0) {
    suggestedTitle = headerCandidates[0];
  } else if (fileName && fileName.trim()) {
    suggestedTitle = fileName
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!suggestedTitle) {
    suggestedTitle = 'Untitled Question Paper';
  }

  const headerAndName = `${headerCandidates.join(' ')} ${fileName ?? ''}`;
  const yearMatch = headerAndName.match(/\b(19\d{2}|20[0-3]\d)\b/);
  const detectedYear = yearMatch ? yearMatch[1] : null;

  const detectedLanguage = detectTextLanguage(rawText);
  const sectionSet = new Set<string>();
  for (const q of questions ?? []) {
    if (q.sectionLabel) sectionSet.add(q.sectionLabel);
  }

  return {
    suggestedTitle,
    detectedYear,
    detectedLanguage,
    detectedSections: Array.from(sectionSet),
    totalQuestions: questions?.length ?? 0,
  };
}

function classifySingleQuestionDeterministic(q: ParsedQuestionItem): ClassifiedQuestionDraft {
  const combinedText = [q.originalText, q.optionA, q.optionB, q.optionC, q.optionD, q.explanation ?? '']
    .filter(Boolean)
    .join(' ');
  const lang = detectTextLanguage(combinedText);

  // 1. Check explicit section heading first (highest reliability when paper has subject sections)
  if (q.sectionLabel) {
    for (const rule of SUBJECT_RULES) {
      if (rule.sectionPatterns.some((rx) => rx.test(q.sectionLabel!))) {
        const chapter = detectChapterForRule(rule, combinedText);
        return {
          ...q,
          detectedSubject: rule.name,
          detectedChapter: chapter,
          language: lang,
          classificationConfidence: 0.95,
          classificationStatus: 'auto',
          classificationReason: `Matched section heading "${q.sectionLabel}"`,
        };
      }
    }
  }

  // 2. Score content against subject keyword/symbol rules
  const scores: Array<{ rule: SubjectRule; score: number; strongHits: number }> = [];
  for (const rule of SUBJECT_RULES) {
    let score = 0;
    let strongHits = 0;
    for (const rx of rule.strongPatterns) {
      const m = combinedText.match(rx);
      if (m) {
        score += 3;
        strongHits += 1;
      }
    }
    for (const rx of rule.weakPatterns) {
      if (rx.test(combinedText)) {
        score += 1;
      }
    }
    if (score > 0) {
      scores.push({ rule, score, strongHits });
    }
  }

  scores.sort((a, b) => b.score - a.score || b.strongHits - a.strongHits);

  if (scores.length === 0) {
    return {
      ...q,
      detectedSubject: 'Unclassified',
      detectedChapter: null,
      language: lang,
      classificationConfidence: 0,
      classificationStatus: 'unclassified',
      classificationReason: 'No clear subject signals detected',
    };
  }

  const best = scores[0];
  const second = scores[1];
  const margin = second ? best.score - second.score : best.score;

  // Non-fabrication threshold: require either >= 1 strong hit or score >= 3 with clear margin
  if (best.score < 2 || (best.strongHits === 0 && best.score < 3) || (best.score <= 3 && margin === 0)) {
    return {
      ...q,
      detectedSubject: 'Unclassified',
      detectedChapter: null,
      language: lang,
      classificationConfidence: Math.min(0.4, best.score * 0.1),
      classificationStatus: 'unclassified',
      classificationReason: 'Ambiguous or insufficient evidence for automatic subject assignment',
    };
  }

  const confidence = Math.min(0.92, Number((0.55 + best.score * 0.06 + Math.min(margin, 4) * 0.03).toFixed(2)));
  const chapter = detectChapterForRule(best.rule, combinedText);

  return {
    ...q,
    detectedSubject: best.rule.name,
    detectedChapter: chapter,
    language: lang,
    classificationConfidence: confidence,
    classificationStatus: 'auto',
    classificationReason: chapter
      ? `Content signals matched ${best.rule.name} (${chapter})`
      : `Content signals matched ${best.rule.name}`,
  };
}

function detectChapterForRule(rule: SubjectRule, text: string): string | null {
  let bestChapter: string | null = null;
  let bestHits = 0;
  for (const ch of rule.chapters) {
    let hits = 0;
    for (const rx of ch.patterns) {
      if (rx.test(text)) hits++;
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestChapter = ch.name;
    }
  }
  return bestHits > 0 ? bestChapter : null;
}

export async function classifyPaperQuestions(
  questions: ParsedQuestionItem[],
  existingSubjectNames: string[] = []
): Promise<{
  questions: ClassifiedQuestionDraft[];
  subjectBreakdown: SubjectBreakdownItem[];
  usedAiEnhancement: boolean;
}> {
  const drafts = questions.map((q) => classifySingleQuestionDeterministic(q));
  let usedAiEnhancement = false;

  // Optional Gemini enhancement ONLY for unclassified or low-confidence questions when Gemini secret is configured
  const candidates = drafts
    .map((d, idx) => ({ d, idx }))
    .filter(({ d }) => d.classificationStatus === 'unclassified' || d.classificationConfidence < 0.72);

  if (isGeminiConfigured() && candidates.length > 0 && candidates.length <= 60) {
    try {
      const ai = createGeminiClient();

      const knownSubjects = Array.from(
        new Set([...SUBJECT_RULES.map((r) => r.name), ...existingSubjectNames.filter((n) => n !== 'Unclassified')])
      );

      const promptPayload = candidates.map(({ d, idx }) => ({
        index: idx,
        questionNumber: d.questionNumber,
        sectionLabel: d.sectionLabel,
        text: d.originalText.slice(0, 320),
        options: [d.optionA, d.optionB, d.optionC, d.optionD].map((o) => o.slice(0, 80)),
      }));

      const response = await ai.models.generateContent({
        model: GEMINI_OCR_MODEL,
        contents: [
          `Classify each exam question into a subject and optional chapter/topic.
Rules:
- Prefer one of these standard subject names when it clearly fits: ${knownSubjects.join(', ')}.
- If a question clearly belongs to another real academic subject, you may return that concise subject name.
- CRITICAL: Never guess or fabricate. If a question is ambiguous or lacks sufficient evidence, set subject to "Unclassified" and chapter to "".
- Only provide a chapter/topic when clearly supported by the question text; otherwise return "" for chapter.
- Return confidence between 0 and 1.

Questions JSON:
${JSON.stringify(promptPayload)}`,
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                index: { type: Type.INTEGER },
                subject: { type: Type.STRING },
                chapter: { type: Type.STRING },
                confidence: { type: Type.NUMBER },
              },
              required: ['index', 'subject', 'chapter', 'confidence'],
            },
          },
        },
      });

      const rawJson = response.text?.trim();
      if (rawJson) {
        const parsed = JSON.parse(rawJson) as Array<{
          index: number;
          subject: string;
          chapter: string;
          confidence: number;
        }>;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const target = drafts[item.index];
            if (!target) continue;
            const subj = (item.subject ?? '').trim();
            const chap = (item.chapter ?? '').trim();
            const conf = Number.isFinite(item.confidence) ? Math.max(0, Math.min(1, item.confidence)) : 0;

            if (subj && subj.toLowerCase() !== 'unclassified' && conf >= 0.65) {
              target.detectedSubject = subj;
              target.detectedChapter = chap || target.detectedChapter || null;
              target.classificationConfidence = Number(conf.toFixed(2));
              target.classificationStatus = 'auto';
              target.classificationReason = 'Classified via Gemini content analysis';
              usedAiEnhancement = true;
            }
          }
        }
      }
    } catch {
      // Fall back silently to deterministic classification; never block workflow
    }
  }

  return {
    questions: drafts,
    subjectBreakdown: buildSubjectBreakdown(drafts),
    usedAiEnhancement,
  };
}

export function buildSubjectBreakdown(
  items: Array<{ detectedSubject?: string; subjectName?: string; detectedChapter?: string | null; chapterName?: string | null }>
): SubjectBreakdownItem[] {
  const map = new Map<string, { count: number; chapters: Map<string, number> }>();
  for (const item of items) {
    const subj = (item.detectedSubject || item.subjectName || 'Unclassified').trim() || 'Unclassified';
    const chap = (item.detectedChapter ?? item.chapterName ?? '').trim();
    const entry = map.get(subj) ?? { count: 0, chapters: new Map<string, number>() };
    entry.count += 1;
    if (chap) {
      entry.chapters.set(chap, (entry.chapters.get(chap) ?? 0) + 1);
    }
    map.set(subj, entry);
  }

  return Array.from(map.entries())
    .map(([subjectName, data]) => ({
      subjectName,
      count: data.count,
      chapters: Array.from(data.chapters.entries())
        .map(([chapterName, count]) => ({ chapterName, count }))
        .sort((a, b) => b.count - a.count),
    }))
    .sort((a, b) => {
      if (a.subjectName === 'Unclassified') return 1;
      if (b.subjectName === 'Unclassified') return -1;
      return b.count - a.count;
    });
}
