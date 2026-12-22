/**
 * Curated mood configuration per language.
 * Mood chips search JioSaavn playlists (never mood keywords against song titles)
 * and top up from curated artistSeeds if fewer than 6 clean tracks survive filtering.
 */
const MOODS_CONFIG = {
  malayalam: {
    romantic: {
      playlistQueries: ['Malayalam Romantic Hits', 'Best of Malayalam Love Songs'],
      artistSeeds: ['KS Harisankar', 'Vineeth Sreenivasan', 'Hesham Abdul Wahab', 'Shreya Ghoshal'],
      excludeKeywords: ['sad', 'breakup', 'devotional', 'bhakti'],
    },
    melody: {
      playlistQueries: ['Vidyasagar Malayalam', 'K.S. Chithra Malayalam'],
      artistSeeds: ['Vidyasagar', 'K.S. Chithra', 'K.J. Yesudas', 'Gopi Sundar'],
      excludeKeywords: ['mass', 'item', 'dj'],
    },
    mass: {
      playlistQueries: ['Malayalam Mass Songs', 'Malayalam Party Hits', 'Malayalam Mass BGM Hits'],
      artistSeeds: ['Jakes Bejoy', 'Sushin Shyam', 'Vishnu Vijay', 'Ravi Basrur'],
      excludeKeywords: ['lullaby', 'devotional', 'bhakti'],
    },
    sad: {
      playlistQueries: ['Malayalam Sad Songs', 'K. J. Yesudas Sad Songs Malayalam'],
      artistSeeds: ['K.J. Yesudas', 'KS Harisankar', 'Govind Vasantha', 'Sushin Shyam'],
      excludeKeywords: ['party', 'dance', 'dj', 'illuminati'],
    },
    '90s': {
      playlistQueries: ['Malayalam 90s Hits', 'K S Chithra 90s Hits Malayalam'],
      artistSeeds: ['Vidyasagar', 'K.J. Yesudas', 'K.S. Chithra', 'M.G. Sreekumar'],
      yearRange: [1990, 1999],
      excludeKeywords: ['2020', '2021', '2022', '2023', '2024', '2025', '2026'],
    },
    devotional: {
      playlistQueries: ['Malayalam Devotional Songs', 'Malayalam Bhakti'],
      artistSeeds: ['K.J. Yesudas', 'P. Jayachandran', 'K.S. Chithra', 'Madhu Balakrishnan'],
      excludeKeywords: ['party', 'mass', 'item', 'dj'],
    },
  },

  tamil: {
    romantic: {
      playlistQueries: ['Tamil Romantic Hits', 'Ilaiyaraaja Love Songs Tamil'],
      artistSeeds: ['Anirudh Ravichander', 'Sid Sriram', 'A.R. Rahman', 'Harris Jayaraj'],
      excludeKeywords: ['sad', 'devotional', 'bhakti'],
    },
    melody: {
      playlistQueries: ['Tamil Melody', 'Manam Virumbum Melody'],
      artistSeeds: ['A.R. Rahman', 'Yuvan Shankar Raja', 'Harris Jayaraj', 'Chinmayi'],
      excludeKeywords: ['mass', 'dj'],
    },
    mass: {
      playlistQueries: ['Tamil Mass Hits', 'Semma Mass Tamil'],
      artistSeeds: ['Anirudh Ravichander', 'Santhosh Narayanan', 'Yuvan Shankar Raja'],
      excludeKeywords: ['lullaby', 'devotional', 'bhakti'],
    },
    sad: {
      playlistQueries: ['Tamil Sad Songs', 'Sad Love Tamil'],
      artistSeeds: ['Yuvan Shankar Raja', 'Sid Sriram', 'Pradeep Kumar', 'A.R. Rahman'],
      excludeKeywords: ['party', 'dance', 'dj'],
    },
    '90s': {
      playlistQueries: ['Tamil 90s Hits', 'Best Of 90s Tamil'],
      artistSeeds: ['A.R. Rahman', 'Ilaiyaraaja', 'S.P. Balasubrahmanyam', 'K.S. Chithra'],
      yearRange: [1990, 1999],
      excludeKeywords: ['2020', '2021', '2022', '2023', '2024', '2025', '2026'],
    },
    devotional: {
      playlistQueries: ['Tamil Bhakti', 'Murugan Songs Tamil'],
      artistSeeds: ['T.M. Soundararajan', 'Sirkazhi Govindarajan', 'K.J. Yesudas', 'Unnikrishnan'],
      excludeKeywords: ['party', 'mass', 'item', 'dj'],
    },
  },

  hindi: {
    romantic: {
      playlistQueries: ['Hindi Romantic Hits', 'Romantic Hits 2025 Hindi'],
      artistSeeds: ['Arijit Singh', 'Atif Aslam', 'Shreya Ghoshal', 'Pritam'],
      excludeKeywords: ['sad', 'devotional', 'bhakti'],
    },
    melody: {
      playlistQueries: ['Hindi Acoustic', 'Bollywood Melodies'],
      artistSeeds: ['Sonu Nigam', 'Shreya Ghoshal', 'Pritam', 'Amit Trivedi'],
      excludeKeywords: ['dj', 'item'],
    },
    mass: {
      playlistQueries: ['Hindi Party Hits', 'Bollywood Party Hits Essentials'],
      artistSeeds: ['Vishal-Shekhar', 'Pritam', 'Badshah', 'Sunidhi Chauhan'],
      excludeKeywords: ['lullaby', 'devotional', 'bhakti'],
    },
    sad: {
      playlistQueries: ['Hindi Sad Songs', 'Arijit Singh Sad Songs Hindi'],
      artistSeeds: ['Arijit Singh', 'Jubin Nautiyal', 'Atif Aslam', 'Mithoon'],
      excludeKeywords: ['party', 'dance', 'dj'],
    },
    '90s': {
      playlistQueries: ['Hindi 90s Hits', 'Decade Of Heroes 1990s'],
      artistSeeds: ['Kumar Sanu', 'Udit Narayan', 'Alka Yagnik', 'Sonu Nigam'],
      yearRange: [1990, 1999],
      excludeKeywords: ['2020', '2021', '2022', '2023', '2024', '2025', '2026'],
    },
    devotional: {
      playlistQueries: ['Hindi Devotional', 'Hindi Bhakti Songs'],
      artistSeeds: ['Anuradha Paudwal', 'Hariharan', 'Sonu Nigam', 'Jubin Nautiyal'],
      excludeKeywords: ['party', 'mass', 'dj'],
    },
  },

  english: {
    romantic: {
      playlistQueries: ['English Romantic Hits', 'Romantic Top 40 English'],
      artistSeeds: ['Ed Sheeran', 'Taylor Swift', 'Bruno Mars', 'The Weeknd'],
      excludeKeywords: ['devotional', 'gospel'],
    },
    melody: {
      playlistQueries: ['English Acoustic Hits', 'Best Of Acoustic Pop English'],
      artistSeeds: ['Ed Sheeran', 'Coldplay', 'Taylor Swift', 'Billie Eilish'],
      excludeKeywords: ['edm', 'hardstyle'],
    },
    mass: {
      playlistQueries: ['English Party', 'Feel Good Pop'],
      artistSeeds: ['Dua Lipa', 'The Weeknd', 'Bruno Mars', 'Imagine Dragons'],
      excludeKeywords: ['lullaby', 'sleep'],
    },
    sad: {
      playlistQueries: ['English Sad Songs', 'Best Of Sad Romantic English'],
      artistSeeds: ['Billie Eilish', 'Taylor Swift', 'Coldplay', 'Adele'],
      excludeKeywords: ['party', 'workout'],
    },
    '90s': {
      playlistQueries: ['English 90s Hits', 'Best Of 90s Pop English'],
      artistSeeds: ['Backstreet Boys', 'Whitney Houston', 'Mariah Carey', 'Celine Dion'],
      yearRange: [1990, 1999],
      excludeKeywords: ['2020', '2021', '2022', '2023', '2024', '2025', '2026'],
    },
    devotional: {
      playlistQueries: ['English Gospel', 'Christian Worship Hits'],
      artistSeeds: ['Hillsong Worship', 'Lauren Daigle', 'Elevation Worship'],
      excludeKeywords: ['party', 'club', 'explicit'],
    },
  },

  telugu: {
    romantic: {
      playlistQueries: ['Telugu Romantic Hits', 'Telugu Love Songs'],
      artistSeeds: ['Sid Sriram', 'Devi Sri Prasad', 'Anurag Kulkarni', 'Shreya Ghoshal'],
      excludeKeywords: ['sad', 'devotional', 'bhakti'],
    },
    melody: {
      playlistQueries: ['Telugu Melody', 'Telugu Evergreen Melodies'],
      artistSeeds: ['Devi Sri Prasad', 'M.M. Keeravani', 'Sid Sriram', 'Thaman S'],
      excludeKeywords: ['mass', 'dj'],
    },
    mass: {
      playlistQueries: ['Telugu Mass Hits', 'Telugu Party Hits'],
      artistSeeds: ['Devi Sri Prasad', 'Thaman S', 'Anirudh Ravichander', 'Ram Miriyala'],
      excludeKeywords: ['lullaby', 'devotional', 'bhakti'],
    },
    sad: {
      playlistQueries: ['Telugu Sad Songs', 'Telugu Heartbreak Songs'],
      artistSeeds: ['Sid Sriram', 'Anurag Kulkarni', 'Thaman S'],
      excludeKeywords: ['party', 'dance', 'dj'],
    },
    '90s': {
      playlistQueries: ['Telugu 90s Hits', 'Best Of 90s Telugu'],
      artistSeeds: ['S.P. Balasubrahmanyam', 'K.S. Chithra', 'M.M. Keeravani'],
      yearRange: [1990, 1999],
      excludeKeywords: ['2020', '2021', '2022', '2023', '2024', '2025', '2026'],
    },
    devotional: {
      playlistQueries: ['Telugu Devotional Songs', 'Telugu Bhakti'],
      artistSeeds: ['S.P. Balasubrahmanyam', 'K.J. Yesudas', 'M.M. Keeravani'],
      excludeKeywords: ['party', 'mass', 'dj'],
    },
  },

  kannada: {
    romantic: {
      playlistQueries: ['Kannada Romantic Hits', 'Kannada Love Songs'],
      artistSeeds: ['Sanjith Hegde', 'Sonu Nigam', 'Armaan Malik', 'Shreya Ghoshal'],
      excludeKeywords: ['sad', 'devotional', 'bhakti'],
    },
    melody: {
      playlistQueries: ['Kannada Melody', 'Kannada Hit Melodies'],
      artistSeeds: ['Sonu Nigam', 'Vijay Prakash', 'Sanjith Hegde', 'Arjun Janya'],
      excludeKeywords: ['mass', 'dj'],
    },
    mass: {
      playlistQueries: ['Kannada Mass Hits', 'Kannada Party Hits'],
      artistSeeds: ['Ravi Basrur', 'Arjun Janya', 'B. Ajaneesh Loknath', 'Charan Raj'],
      excludeKeywords: ['lullaby', 'devotional', 'bhakti'],
    },
    sad: {
      playlistQueries: ['Kannada Sad Songs', 'Kannada Emotional Hits'],
      artistSeeds: ['Sanjith Hegde', 'Sonu Nigam', 'Vijay Prakash'],
      excludeKeywords: ['party', 'dance', 'dj'],
    },
    '90s': {
      playlistQueries: ['Kannada 90s Hits', 'Best Of 90s Kannada'],
      artistSeeds: ['S.P. Balasubrahmanyam', 'K.S. Chithra', 'Rajesh Krishnan'],
      yearRange: [1990, 1999],
      excludeKeywords: ['2020', '2021', '2022', '2023', '2024', '2025', '2026'],
    },
    devotional: {
      playlistQueries: ['Kannada Devotional Songs', 'Kannada Bhakti'],
      artistSeeds: ['Vijay Prakash', 'K.J. Yesudas', 'S.P. Balasubrahmanyam'],
      excludeKeywords: ['party', 'mass', 'dj'],
    },
  },
};

const VALID_MOOD_IDS = new Set(['romantic', 'melody', 'mass', 'sad', '90s', 'devotional']);

function getMoodConfig(lang, mood) {
  const normLang = String(lang || '').trim().toLowerCase();
  const normMood = String(mood || '').trim().toLowerCase();
  if (!VALID_MOOD_IDS.has(normMood)) return null;
  if (MOODS_CONFIG[normLang]?.[normMood]) {
    return MOODS_CONFIG[normLang][normMood];
  }
  const labelLang = normLang ? normLang[0].toUpperCase() + normLang.slice(1) : 'Indian';
  const fallbackQueries = {
    romantic: [`${labelLang} Romantic Hits`, `${labelLang} Love Songs`],
    melody: [`${labelLang} Melody`, `${labelLang} Evergreen Hits`],
    mass: [`${labelLang} Party Hits`, `${labelLang} Dance Hits`],
    sad: [`${labelLang} Sad Songs`, `${labelLang} Heartbreak`],
    '90s': [`${labelLang} 90s Hits`, `Best Of 90s ${labelLang}`],
    devotional: [`${labelLang} Devotional Songs`, `${labelLang} Bhakti`],
  };
  return {
    playlistQueries: fallbackQueries[normMood] || [`${labelLang} ${normMood}`],
    artistSeeds: [],
    ...(normMood === '90s' ? { yearRange: [1990, 1999] } : {}),
    excludeKeywords: [],
  };
}

module.exports = {
  MOODS_CONFIG,
  VALID_MOOD_IDS,
  getMoodConfig,
};
