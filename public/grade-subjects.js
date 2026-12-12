(function (root, factory) {
  const subjects = factory();
  if (typeof module === 'object' && module.exports) module.exports = subjects;
  else root.ALETA_GRADE_SUBJECTS = subjects;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  const COMMON = Object.freeze([
    'Mathematics', 'English', 'Geography', 'History', 'Economics',
    'Citizenship Education', 'Information Technology (IT)', 'Physics',
    'Chemistry', 'Biology'
  ]);
  const NATURAL = Object.freeze([
    'Mathematics', 'English', 'Physics', 'Chemistry', 'Biology',
    'Agriculture', 'Information Technology (IT)'
  ]);
  const SOCIAL = Object.freeze([
    'Mathematics', 'English', 'Geography', 'History', 'Economics',
    'Citizenship Education', 'Information Technology (IT)'
  ]);
  const GRADE_12 = Object.freeze([
    'Mathematics', 'Physics', 'Chemistry', 'Biology', 'English',
    'Aptitude', 'Geography', 'History', 'Economics', 'Civics',
    'Information Technology'
  ]);
  const ALL = Object.freeze([...new Set([...COMMON, ...NATURAL, ...SOCIAL, ...GRADE_12])]);

  function forGrade(grade, stream) {
    if (grade === '9' || grade === '10') return COMMON;
    if (grade === '11') {
      if (stream === 'natural') return NATURAL;
      if (stream === 'social') return SOCIAL;
      if (stream === 'both') return NATURAL.filter(subject => SOCIAL.includes(subject));
      return [...new Set([...NATURAL, ...SOCIAL])];
    }
    if (grade === '12') return GRADE_12;
    if (grade === 'all') return ALL;
    return [];
  }

  function isValidSubject(grade, stream, subject) {
    return subject === 'All subjects' || forGrade(grade, stream).includes(subject);
  }

  return Object.freeze({ COMMON, NATURAL, SOCIAL, GRADE_12, ALL, forGrade, isValidSubject });
});
