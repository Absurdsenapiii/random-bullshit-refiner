// Interface wording. "Professional language mode" swaps every casual or
// profane label for a neutral one. Generated documents are always professional.

export interface Copy {
  appName: string;
  shortName: string;
  tagline: string;
  motto: string;
  step1: string;
  step2: string;
  step3: string;
  step4: string;
  step1Intro: string;
  dumpLabel: string;
  dumpPlaceholder: string;
  step2Intro: string;
  targetPlaceholder: string;
  step3Intro: string;
  refineButton: string;
  refining: string;
  step4Intro: string;
  purge: string;
  purgeTitle: string;
  purgeDone: string;
  emptyDump: string;
  nothingYet: string;
}

export const CASUAL: Copy = {
  appName: 'Random Bullshit Refiner™',
  shortName: 'RBR',
  tagline: 'Turn your chaotic life experience into something employable.',
  motto: 'Your bullshit. Your hardware. Your keys. Your data.',
  step1: 'Dump your bullshit',
  step2: "Tell us what you're applying for",
  step3: 'Refine my bullshit',
  step4: 'Review and export',
  step1Intro: 'Everything goes. Jobs, side gigs, school, volunteering, projects, old résumés, half-finished sentences. Messy is fine. Nothing here is sent anywhere until you say so.',
  dumpLabel: 'Your bullshit, unfiltered',
  dumpPlaceholder:
    "e.g. worked at the cafe near my school for 2 years, did the till and opening shifts, trained the new kids. diploma in business 2021. i fix everyone's laptops. volunteer at the animal shelter on weekends...",
  step2Intro: 'A job title, a company, a whole job advert, a link, a screenshot, or just instructions. Any combination works.',
  targetPlaceholder: 'e.g. "Entry-level logistics coordinator at Meridian Freight" or paste the whole job advert here.',
  step3Intro: 'RBR sorts your material into a structured profile, matches it to the role, and shows you what it found. Nothing is used until you approve it.',
  refineButton: 'Refine my bullshit',
  refining: 'Refining your bullshit…',
  step4Intro: 'Pick a tone and format, generate, then edit anything you like before exporting.',
  purge: 'Purge My Bullshit',
  purgeTitle: 'Purge my bullshit',
  purgeDone: 'Bullshit purged.',
  emptyDump: 'Dump something first: type into the box or add a file.',
  nothingYet: 'Nothing refined yet.',
};

export const PROFESSIONAL: Copy = {
  appName: 'RBR Résumé Refiner',
  shortName: 'RBR',
  tagline: 'Turn your experience into an employment-ready résumé.',
  motto: 'Your information. Your hardware. Your keys. Your data.',
  step1: 'Add your background',
  step2: 'Describe the role',
  step3: 'Refine my information',
  step4: 'Review and export',
  step1Intro: 'Add anything relevant: employment, education, volunteering, projects, previous résumés or rough notes. Nothing is sent anywhere until you approve it.',
  dumpLabel: 'Your background',
  dumpPlaceholder: 'e.g. Café crew member for two years: cash handling, opening shifts, trained new staff. Diploma in Business (2021). Weekend volunteer at an animal shelter.',
  step2Intro: 'Enter a job title, company, job advertisement, link, screenshot or instructions, in any combination.',
  targetPlaceholder: 'e.g. "Entry-level logistics coordinator at Meridian Freight", or paste the full job advertisement.',
  step3Intro: 'RBR organises your information into a structured profile, compares it with the role and shows its findings. Nothing is used until you approve it.',
  refineButton: 'Refine my information',
  refining: 'Refining your information…',
  step4Intro: 'Choose a tone and format, generate, then edit before exporting.',
  purge: 'Delete my data',
  purgeTitle: 'Delete my data',
  purgeDone: 'Your data has been deleted.',
  emptyDump: 'Add some information first: type into the box or add a file.',
  nothingYet: 'Nothing refined yet.',
};
