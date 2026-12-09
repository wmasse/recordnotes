// Starting data for the public (Chrome Web Store) build: no courses, no personal data.
// The first Moodle sync adds courses and assignments; class times come from WesMaps.

function guessSemester(now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth();
  if (m >= 7) return { id: `fa${y % 100}`, name: `Fall ${y}`, start: `${y}-09-03`, classesEnd: `${y}-12-10`, end: `${y}-12-18` };
  if (m <= 4) return { id: `sp${y % 100}`, name: `Spring ${y}`, start: `${y}-01-22`, classesEnd: `${y}-05-01`, end: `${y}-05-12` };
  return { id: `su${y % 100}`, name: `Summer ${y}`, start: `${y}-06-01`, classesEnd: `${y}-08-07`, end: `${y}-08-14` };
}

export function seedState() {
  const sem = guessSemester();
  return {
    version: 1,
    currentSemester: sem.id,
    viewSemester: sem.id,
    profile: { name: '', sheetName: '' },
    semesters: [{ ...sem, breaks: [], archived: false }],
    courses: [],
    items: [],
    todos: [],
    inbox: [],
    gym: {
      goalPerWeek: 3,
      plan: [],
      templates: {
        'Push': ['Bench press 3x8', 'Overhead press 3x8', 'Incline dumbbell press 3x10', 'Triceps pushdown 3x12'],
        'Pull': ['Deadlift 3x5', 'Pull-ups 3x8', 'Barbell row 3x8', 'Biceps curl 3x12'],
        'Legs': ['Squat 3x5', 'Romanian deadlift 3x8', 'Leg press 3x10', 'Calf raise 3x15'],
        'Full body': ['Squat 3x5', 'Bench press 3x5', 'Barbell row 3x8', 'Plank 3x45s'],
        'Cardio': ['Run 30 min']
      },
      log: []
    },
    settings: {
      moodleBase: 'https://wesmoodle.wesleyan.edu',
      checkEveryMin: 60,
      readHandouts: true, readAnnouncements: true, flagSuspicious: true, checkSheets: true,
      claudeSites: true,
      remind: [1440, 120], morningSummary: true, morningTime: '08:00', remindClasses: false, remindGym: true,
      quietStart: '23:00', quietEnd: '08:00',
      weekStart: 0, studyStart: '19:00', studyEnd: '22:00',
      theme: 'system', density: 'comfortable', accent: '#2B59C3'
    },
    sync: { last: null, status: 'never', log: [] },
    sentReminders: {}
  };
}
