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
};

const VALID_MOOD_IDS = new Set(['romantic', 'melody', 'mass', 'sad', '90s', 'devotional']);

module.exports = {
  MOODS_CONFIG,
  VALID_MOOD_IDS,
};
