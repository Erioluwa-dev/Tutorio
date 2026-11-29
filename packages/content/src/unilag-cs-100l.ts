// University of Lagos (UNILAG), Computer Science, 100 level. Topics come from the course outlines in the class Drive.
// Only the first semester is seeded: second-semester units and compulsory/elective status are not confirmed yet.
// Codes, titles, units and topics mirror docs/12_MATERIALS_AND_EXAM_PREP.md ("First semester").

export interface ModuleSeed {
  institution: string;
  programme: string;
  level: number;
  semester: "first" | "second";
  code: string;
  title: string;
  /** Null when not yet confirmed. */
  units: number | null;
  /** Null when not yet confirmed. */
  kind: "compulsory" | "elective" | null;
  topics: string[];
  /** Hint for the kind of subject: math, physics, programming, computing or communication. */
  domain: string;
}

const base = { institution: "UNILAG", programme: "Computer Science", level: 100, semester: "first" } as const;

export const unilagCs100FirstSemester: readonly ModuleSeed[] = [
  {
    ...base,
    code: "GST111",
    title: "Use of English and Library (Communication in English)",
    units: 2,
    kind: "compulsory",
    topics: [
      "Listening skills",
      "Sounds of English",
      "Syllable, stress and intonation",
      "Effective reading strategies",
      "Comprehension and summary",
      "Study reading",
      "Paragraph writing",
      "Essay writing",
      "Vocabulary development",
      "Word classes and phrases",
      "Clauses and sentences",
      "Information retrieval tools",
      "Search strategy",
      "Style manuals",
    ],
    domain: "communication",
  },
  {
    ...base,
    code: "MTH101",
    title: "Elementary Mathematics I (Algebra and Trigonometry)",
    units: 2,
    kind: "compulsory",
    topics: [
      "Elementary set theory",
      "Real numbers",
      "Mathematical induction",
      "Quadratic equations",
      "Binomial theorem",
      "Complex numbers",
      "De Moivre's theorem",
      "Circular measure",
      "Trigonometric functions of angles",
    ],
    domain: "math",
  },
  {
    ...base,
    code: "PHY101",
    title: "General Physics I (Mechanics)",
    units: 2,
    kind: "compulsory",
    topics: [
      "Newton's laws of motion",
      "Work, energy and power",
      "Linear momentum and its conservation",
      "Centre of mass",
      "Circular motion",
      "Rigid body dynamics",
      "Gravitational forces and fields",
    ],
    domain: "physics",
  },
  {
    ...base,
    code: "PHY107",
    title: "General Practical Physics I",
    units: 1,
    kind: "compulsory",
    topics: [],
    domain: "physics",
  },
  {
    ...base,
    code: "STA111",
    title: "Descriptive Statistics",
    units: 3,
    kind: "compulsory",
    topics: [
      "Basic concepts",
      "Data presentation (graphs and charts)",
      "Measures of location, dispersion and partition",
      "Skewness and kurtosis",
      "Rates and ratios",
      "Index numbers",
      "Errors and approximation",
    ],
    domain: "math",
  },
  {
    ...base,
    code: "COS101",
    title: "Introduction to Computing Sciences",
    units: 3,
    kind: "compulsory",
    topics: [
      "Introduction to computers",
      "Evolution of computers",
      "Computer components",
      "Software and programming languages",
      "Processing models and networks",
      "Information representation",
      "Introduction to programming",
      "Control structures in Visual Basic",
      "The Internet",
    ],
    domain: "computing",
  },
  {
    ...base,
    code: "LAG-CSC103",
    title: "Fundamentals of Programming (C)",
    units: 3,
    kind: "compulsory",
    topics: [
      "Introduction to computers and C",
      "Structured program development",
      "Program control",
      "Functions",
      "Arrays",
      "Pointers",
      "Characters and strings",
      "Formatted input/output",
      "Structures, unions, bit manipulation and enumerations",
      "File processing",
      "Data structures",
      "Sorting algorithms and Big O",
      "The preprocessor",
    ],
    domain: "programming",
  },
  {
    ...base,
    code: "LAG-CYB105",
    title: "Introduction to Data Analysis with Statistical Packages (SPSS)",
    units: 2,
    kind: "elective",
    topics: [
      "Introduction to SPSS",
      "Navigating the SPSS environment",
      "Data entry and management",
      "Data visualisation",
      "Correlation",
      "Regression",
      "Graphing relationships",
      "Comparing means",
      "Non-parametric tests",
      "Advanced statistical analysis",
    ],
    domain: "math",
  },
];

/** Source course first. The seed applies a pair once both courses are in the catalog. */
export const modulePrerequisites = ([
  ["MTH101", "MTH102"],
  ["MTH102", "PHY102"],
  ["PHY101", "PHY102"],
  ["STA111", "LAG-CYB105"],
  ["COS101", "COS102"],
  ["LAG-CSC103", "CSC106"],
  ["COS102", "CSC106"],
  ["COS101", "CSC104"],
  ["COS101", "CYB106"],
] as const).map(([prerequisiteCode, code]) => ({ institution: base.institution, code, prerequisiteCode }));

/** Language offerings are kept separate from confirmed catalogue rows; absent second-semester modules stay unseeded. */
export const unilagCs100ModuleLanguages = [
  { institution: "UNILAG", code: "CSC106", languages: ["python", "c"] },
  { institution: "UNILAG", code: "LAG-CSC103", languages: ["c"] },
  { institution: "UNILAG", code: "COS102", languages: ["python"] },
] as const;
