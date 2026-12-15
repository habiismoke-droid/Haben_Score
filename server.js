require('dotenv').config();

const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const FOOTBALL_API = 'https://api.football-data.org/v4';

const SPORTS_API =
  'https://www.thesportsdb.com/api/v1/json/123';

const NEWS_RSS =
  'https://feeds.bbci.co.uk/sport/football/rss.xml';

app.use(express.static(path.join(__dirname, 'public')));

const cache = new Map();

// Cache helper
async function cached(key, ttl, callback) {
  const now = Date.now();
  const saved = cache.get(key);

  if (saved && now - saved.time < ttl) {
    return saved.data;
  }

  const data = await callback();

  cache.set(key, {
    time: now,
    data
  });

  return data;
}

// Generic JSON request
async function requestJSON(url, headers = {}) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      ...headers
    }
  });

  if (!response.ok) {
    const error = new Error(
      `External API error: ${response.status}`
    );

    error.status = response.status;
    throw error;
  }

  return response.json();
}

// Football-Data.org request
async function footballData(endpoint, extraHeaders = {}) {
  if (!TOKEN) {
    const error = new Error(
      'Football API token is not configured.'
    );

    error.status = 503;
    throw error;
  }

  return requestJSON(
    `${FOOTBALL_API}${endpoint}`,
    {
      'X-Auth-Token': TOKEN,
      ...extraHeaders
    }
  );
}

// TheSportsDB request
async function sportsData(endpoint) {
  return requestJSON(`${SPORTS_API}/${endpoint}`);
}

// Error handler
function handleError(res, error) {
  console.error(error.message);

  res.status(error.status || 502).json({
    error: error.message
  });
}

// ----------------------------------
// HEALTH
// ----------------------------------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    configured: Boolean(TOKEN),
    worldwideData: true,
    version: '3.0'
  });
});

// ----------------------------------
// EXISTING COMPETITIONS
// ----------------------------------

async function getCompetitions() {
  const data = await cached(
    'football-competitions',
    600000,
    () => footballData('/competitions')
  );

  return (data.competitions || [])
    .filter(c => c.code)
    .map(c => ({
      id: c.id,
      code: c.code,
      name: c.name,
      area: c.area?.name || '',
      emblem: c.emblem || '',
      type: c.type || ''
    }));
}

app.get('/api/competitions', async (_req, res) => {
  try {
    res.json({
      competitions: await getCompetitions()
    });
  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// WORLD COUNTRIES
// ----------------------------------

app.get('/api/world/countries', async (_req, res) => {
  try {
    const data = await cached(
      'world-countries',
      86400000,
      () => sportsData('all_countries.php')
    );

    const countries = (data.countries || [])
      .map(item => ({
        name: item.name_en || item.name || '',
        flag: item.flag || ''
      }))
      .filter(item => item.name)
      .sort((a, b) => a.name.localeCompare(b.name));

    res.json({
      total: countries.length,
      countries
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// WORLD LEAGUES
// ----------------------------------

app.get('/api/world/leagues', async (req, res) => {
  try {
    const country = String(
      req.query.country || ''
    ).trim();

    if (!country) {
      return res.status(400).json({
        error: 'Country is required.'
      });
    }

    const data = await cached(
      `world-leagues-${country.toLowerCase()}`,
      86400000,
      () => sportsData(
        `search_all_leagues.php?c=${encodeURIComponent(country)}&s=Soccer`
      )
    );

    const leagues = (data.countries || [])
      .map(league => ({
        id: league.idLeague,
        name: league.strLeague,
        country: league.strCountry,
        sport: league.strSport,
        badge: league.strBadge || '',
        logo: league.strLogo || '',
        alternate: league.strLeagueAlternate || ''
      }));

    res.json({
      country,
      total: leagues.length,
      leagues
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// WORLD TEAM SEARCH
// ----------------------------------

app.get('/api/world/teams', async (req, res) => {
  try {
    const name = String(
      req.query.name || ''
    ).trim();

    if (!name) {
      return res.status(400).json({
        error: 'Team name is required.'
      });
    }

    const data = await cached(
      `world-team-search-${name.toLowerCase()}`,
      3600000,
      () => sportsData(
        `searchteams.php?t=${encodeURIComponent(name)}`
      )
    );

    const teams = (data.teams || []).map(team => ({
      id: team.idTeam,
      name: team.strTeam,
      shortName: team.strTeamShort,
      country: team.strCountry,
      league: team.strLeague,
      sport: team.strSport,
      stadium: team.strStadium,
      badge: team.strBadge,
      logo: team.strLogo
    }));

    res.json({
      total: teams.length,
      teams
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// TEAM PROFILE
// ----------------------------------

app.get('/api/world/team/:id', async (req, res) => {
  try {
    const id = String(req.params.id);

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({
        error: 'Invalid team ID.'
      });
    }

    const data = await cached(
      `world-team-${id}`,
      3600000,
      () => sportsData(
        `lookupteam.php?id=${encodeURIComponent(id)}`
      )
    );

    const team = data.teams?.[0];

    if (!team) {
      return res.status(404).json({
        error: 'Team not found.'
      });
    }

    res.json({
      id: team.idTeam,
      name: team.strTeam,
      shortName: team.strTeamShort,
      country: team.strCountry,
      league: team.strLeague,
      sport: team.strSport,

      founded: team.intFormedYear,
      stadium: team.strStadium,
      description: team.strDescriptionEN,

      badge: team.strBadge,
      logo: team.strLogo,
      banner: team.strBanner,

      website: team.strWebsite,
      facebook: team.strFacebook,
      instagram: team.strInstagram,

      coach: team.strManager || null
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// TEAM PLAYERS
// ----------------------------------

app.get('/api/world/team/:id/players', async (req, res) => {
  try {
    const id = String(req.params.id);

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({
        error: 'Invalid team ID.'
      });
    }

    const data = await cached(
      `world-players-${id}`,
      3600000,
      () => sportsData(
        `lookup_all_players.php?id=${encodeURIComponent(id)}`
      )
    );

    const players = (data.player || []).map(player => ({
      id: player.idPlayer,
      name: player.strPlayer,
      nationality: player.strNationality,
      position: player.strPosition,
      number: player.strNumber,
      dateOfBirth: player.dateBorn,
      photo: player.strCutout || player.strThumb || ''
    }));

    res.json({
      teamId: id,
      total: players.length,
      players
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// FOOTBALL NEWS
// ----------------------------------

function cleanXML(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

app.get('/api/news', async (_req, res) => {
  try {
    const news = await cached(
      'football-news',
      600000,
      async () => {
        const response = await fetch(NEWS_RSS);

        if (!response.ok) {
          throw new Error('News source unavailable.');
        }

        const xml = await response.text();

        const items = xml.match(/<item[\s\S]*?<\/item>/g) || [];

        return items.slice(0, 20).map(item => {
          const getTag = tag => {
            const match = item.match(
              new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`)
            );

            return match ? cleanXML(match[1]) : '';
          };

          return {
            title: getTag('title'),
            description: getTag('description'),
            link: getTag('link'),
            published: getTag('pubDate'),
            source: 'BBC Sport'
          };
        }).filter(item => item.title && item.link);
      }
    );

    res.json({
      total: news.length,
      news
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// FOOTBALL AREAS
// ----------------------------------

app.get('/api/areas', async (_req, res) => {
  try {
    const data = await cached(
      'football-areas',
      86400000,
      () => footballData('/areas')
    );

    res.json({
      areas: data.areas || []
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// MATCHES
// ----------------------------------

app.get('/api/matches', async (req, res) => {
  try {
    const today = new Date();

    const dateFrom =
      req.query.dateFrom ||
      today.toISOString().slice(0, 10);

    const nextWeek = new Date(today);
    nextWeek.setDate(today.getDate() + 7);

    const dateTo =
      req.query.dateTo ||
      nextWeek.toISOString().slice(0, 10);

    const code = String(
      req.query.competition || ''
    ).toUpperCase();

    let endpoint =
      `/matches?dateFrom=${encodeURIComponent(dateFrom)}` +
      `&dateTo=${encodeURIComponent(dateTo)}`;

    if (code) {
      const competitions = await getCompetitions();

      if (!competitions.some(c => c.code === code)) {
        return res.status(400).json({
          error: 'Competition unavailable.'
        });
      }

      endpoint =
        `/competitions/${encodeURIComponent(code)}/matches` +
        `?dateFrom=${encodeURIComponent(dateFrom)}` +
        `&dateTo=${encodeURIComponent(dateTo)}`;
    }

    const data = await cached(
      `matches-${endpoint}`,
      30000,
      () => footballData(endpoint)
    );

    const matches = (data.matches || []).map(m => {
      const score = m.score || {};

      const scoreOptions = [
        score.fullTime,
        score.regularTime,
        score.halfTime
      ];

      const currentScore = scoreOptions.find(
        s => s && s.home != null && s.away != null
      ) || {};

      return {
        id: m.id,
        competition: m.competition?.name || 'Football',
        code: m.competition?.code || code,
        utcDate: m.utcDate,
        status: m.status,
        minute: m.minute || null,
        matchday: m.matchday,

        home: m.homeTeam?.name || 'Home team',
        away: m.awayTeam?.name || 'Away team',

        homeTeamId: m.homeTeam?.id,
        awayTeamId: m.awayTeam?.id,

        homeCrest: m.homeTeam?.crest || '',
        awayCrest: m.awayTeam?.crest || '',

        homeScore: currentScore.home ?? null,
        awayScore: currentScore.away ?? null
      };
    });

    res.json({ matches });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// STANDINGS
// ----------------------------------

app.get('/api/standings/:code', async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();

    const competitions = await getCompetitions();

    if (!competitions.some(c => c.code === code)) {
      return res.status(400).json({
        error: 'Competition unavailable.'
      });
    }

    const data = await cached(
      `standings-${code}`,
      120000,
      () => footballData(
        `/competitions/${encodeURIComponent(code)}/standings`
      )
    );

    const table =
      data.standings?.find(s => s.type === 'TOTAL')?.table ||
      data.standings?.[0]?.table ||
      [];

    res.json({
      competition: data.competition?.name || code,

      table: table.map(row => ({
        position: row.position,
        team: row.team?.name,
        teamId: row.team?.id,
        crest: row.team?.crest,

        played: row.playedGames,
        won: row.won,
        drawn: row.draw,
        lost: row.lost,

        goalsFor: row.goalsFor,
        goalsAgainst: row.goalsAgainst,
        goalDifference: row.goalDifference,
        points: row.points
      }))
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// TOP SCORERS
// ----------------------------------

app.get('/api/scorers/:code', async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();

    const competitions = await getCompetitions();

    if (!competitions.some(c => c.code === code)) {
      return res.status(400).json({
        error: 'Competition unavailable.'
      });
    }

    const data = await cached(
      `scorers-${code}`,
      300000,
      () => footballData(
        `/competitions/${encodeURIComponent(code)}/scorers`
      )
    );

    res.json({
      competition: data.competition?.name || code,

      scorers: (data.scorers || []).map((item, index) => ({
        position: index + 1,
        playerId: item.player?.id,
        name: item.player?.name,
        nationality: item.player?.nationality,

        team: item.team?.name,
        teamCrest: item.team?.crest,

        played: item.playedMatches,
        goals: item.goals,
        assists: item.assists,
        penalties: item.penalties
      }))
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// EXISTING TEAM DETAILS
// ----------------------------------

app.get('/api/teams/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        error: 'Invalid team ID.'
      });
    }

    const data = await cached(
      `team-${id}`,
      600000,
      () => footballData(`/teams/${id}`)
    );

    res.json({
      id: data.id,
      name: data.name,
      shortName: data.shortName,
      crest: data.crest,

      area: data.area?.name || '',
      founded: data.founded,
      venue: data.venue,

      coach: data.coach || null,

      squad: (data.squad || []).map(player => ({
        id: player.id,
        name: player.name,
        position: player.position,
        nationality: player.nationality,
        shirtNumber: player.shirtNumber,
        dateOfBirth: player.dateOfBirth
      }))
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// MATCH DETAILS
// ----------------------------------

app.get('/api/match/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({
        error: 'Invalid match ID.'
      });
    }

    const headers = {
      'X-Unfold-Lineups': 'true',
      'X-Unfold-Bookings': 'true',
      'X-Unfold-Subs': 'true',
      'X-Unfold-Goals': 'true'
    };

    const m = await cached(
      `match-${id}`,
      30000,
      () => footballData(`/matches/${id}`, headers)
    );

    function formatTeam(team) {
      return {
        id: team?.id,
        name: team?.name,
        crest: team?.crest,

        formation: team?.formation || null,
        coach: team?.coach || null,

        lineup: team?.lineup || [],
        bench: team?.bench || [],

        statistics: team?.statistics || null
      };
    }

    res.json({
      id: m.id,
      competition: m.competition?.name,
      utcDate: m.utcDate,
      status: m.status,
      minute: m.minute,
      venue: m.venue,

      homeTeam: formatTeam(m.homeTeam),
      awayTeam: formatTeam(m.awayTeam),

      score: m.score,

      goals: m.goals || [],
      bookings: m.bookings || [],
      substitutions: m.substitutions || [],

      referees: m.referees || []
    });

  } catch (e) {
    handleError(res, e);
  }
});

// ----------------------------------
// UNKNOWN ROUTES
// ----------------------------------

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({
      error: 'API endpoint not found.'
    });
  }

  res.sendFile(
    path.join(__dirname, 'public', 'index.html')
  );
});

// ----------------------------------
// START SERVER
// ----------------------------------

app.listen(PORT, () => {
  console.log(
    `HABENSCORE 3.0 running on port ${PORT}`
  );
});
