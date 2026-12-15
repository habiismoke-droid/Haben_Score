require('dotenv').config();

const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const FOOTBALL_API = 'https://api.football-data.org/v4';
const SPORTS_API = 'https://www.thesportsdb.com/api/v1/json/123';
const NEWS_RSS = 'https://feeds.bbci.co.uk/sport/football/rss.xml';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
// --------------------------------------------------
// CACHE WITH REQUEST DEDUPLICATION
// --------------------------------------------------

const cache = new Map();
const pendingRequests = new Map();

async function cached(key, ttl, callback) {
    const existing = cache.get(key);

    if (existing && Date.now() < existing.expiry) {
        return existing.data;
    }

    if (pendingRequests.has(key)) {
        return pendingRequests.get(key);
    }

    const request = (async () => {
        try {
            const data = await callback();

            cache.set(key, {
                data,
                expiry: Date.now() + ttl
            });

            return data;
        } catch (error) {
            // Keep previously cached data as a temporary fallback.
            if (existing) {
                console.error(
                    `Using cached fallback for ${key}:`,
                    error.message
                );

                return existing.data;
            }

            throw error;
        } finally {
            pendingRequests.delete(key);
        }
    })();

    pendingRequests.set(key, request);
    return request;
}
// --------------------------------------------------
// API REQUEST HELPERS WITH SOURCE DIAGNOSTICS
// --------------------------------------------------

async function requestJSON(url, headers = {}) {
    const hostname = new URL(url).hostname;

    try {
        const response = await fetch(url, {
            headers,
            signal: AbortSignal.timeout(15000)
        });

        if (!response.ok) {
            const retryAfter = response.headers.get('retry-after');

            console.error(
                `API ERROR | Source: ${hostname} | Status: ${response.status} | Retry-After: ${retryAfter || 'not provided'}`
            );

            throw new Error(
                `${hostname} returned HTTP ${response.status}`
            );
        }

        return await response.json();

    } catch (error) {
        console.error(
            `API CONNECTION ERROR | Source: ${hostname} | ${error.message}`
        );

        throw error;
    }
}

async function footballData(endpoint) {
    if (!TOKEN) {
        throw new Error(
            'FOOTBALL_DATA_TOKEN is not configured'
        );
    }

    return requestJSON(
        `${FOOTBALL_API}${endpoint}`,
        {
            'X-Auth-Token': TOKEN
        }
    );
}

async function sportsData(endpoint) {
    return requestJSON(
        `${SPORTS_API}/${endpoint}`
    );
}

function handleError(res, error) {
    console.error('REQUEST FAILED:', error.message);

    res.status(502).json({
        error: 'Unable to retrieve football data.',
        details: error.message
    });
}

// --------------------------------------------------
// HELPER FUNCTIONS
// --------------------------------------------------

function normalize(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

function countryFlag(code) {
    if (!code || !/^[A-Z]{2}$/.test(code)) {
        return '';
    }

    return String.fromCodePoint(
        ...[...code].map(char => 127397 + char.charCodeAt(0))
    );
}

function cleanText(value = '') {
    return String(value)
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<[^>]*>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .trim();
}

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get('/api/health', (req, res) => {
    res.json({
        ok: true,
        configured: Boolean(TOKEN),
        worldwideData: true,
        version: '3.2'
    });
});

// --------------------------------------------------
// COMPETITIONS
// --------------------------------------------------

app.get('/api/competitions', async (req, res) => {
    try {
        const data = await cached('competitions', 3600000, () =>
            footballData('/competitions')
        );

        const competitions = (data.competitions || []).map(c => ({
            id: c.id,
            code: c.code,
            name: c.name,

            area: {
                name: c.area?.name || '',
                code: c.area?.code || '',
                flag: c.area?.flag || ''
            },

            areaName: c.area?.name || '',
            emblem: c.emblem || '',
            type: c.type || ''
        }));

        res.json({
            total: competitions.length,
            competitions
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// WORLD COUNTRIES
// MERGE THESPORTSDB + FOOTBALL-DATA.ORG
// --------------------------------------------------

app.get('/api/world/countries', async (req, res) => {
    try {
        const results = await Promise.allSettled([
            cached('sports-countries', 86400000, () =>
                sportsData('all_countries.php')
            ),

            TOKEN
                ? cached('football-areas', 86400000, () =>
                    footballData('/areas')
                )
                : Promise.reject(
                    new Error('Football-Data token unavailable')
                )
        ]);

        const countries = new Map();
        const sources = [];

        // THESPORTSDB COUNTRIES
        if (results[0].status === 'fulfilled') {
            const list = results[0].value.countries || [];

            for (const item of list) {
                const name = typeof item === 'string'
                    ? item
                    : item.name_en ||
                      item.name ||
                      item.strCountry ||
                      '';

                if (!name) continue;

                const key = normalize(name);

                countries.set(key, {
                    name,
                    code: '',
                    flag: typeof item === 'object'
                        ? item.flag_url_32 || item.flag || ''
                        : '',
                    source: 'TheSportsDB'
                });
            }

            sources.push('TheSportsDB');
        }

        // FOOTBALL-DATA.ORG COUNTRIES
        if (results[1].status === 'fulfilled') {
            const areas = results[1].value.areas || [];

            for (const area of areas) {
                const code = String(
                    area.countryCode || ''
                ).toUpperCase();

                if (!code || !/^[A-Z]{2}$/.test(code)) {
                    continue;
                }

                const name = area.name || '';

                if (!name) continue;

                const key = normalize(name);
                const existing = countries.get(key);

                countries.set(key, {
                    name,
                    code,
                    flag: area.flag || countryFlag(code),
                    source: existing
                        ? 'TheSportsDB + Football-Data.org'
                        : 'Football-Data.org'
                });
            }

            sources.push('Football-Data.org');
        }

        const list = [...countries.values()]
            .sort((a, b) => a.name.localeCompare(b.name));

        res.json({
            total: list.length,
            countries: list,
            sources,
            partial: results.some(
                result => result.status === 'rejected'
            )
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// WORLD LEAGUES
// MERGE THESPORTSDB + FOOTBALL-DATA.ORG
// --------------------------------------------------

app.get('/api/world/leagues', async (req, res) => {
    try {
        const country = String(
            req.query.country || ''
        ).trim();

        if (!country) {
            return res.status(400).json({
                error: 'Please provide a country name.'
            });
        }

        const results = await Promise.allSettled([
            cached(
                `sports-leagues-${normalize(country)}`,
                86400000,
                () => sportsData(
                    `search_all_leagues.php?c=${encodeURIComponent(country)}&s=Soccer`
                )
            ),

            cached('competitions', 3600000, () =>
                footballData('/competitions')
            )
        ]);

        const leagues = new Map();
        const sources = [];

        // THESPORTSDB LEAGUES

        if (results[0].status === 'fulfilled') {
            const list = results[0].value.countries || [];

            for (const league of list) {
                const name = league.strLeague || '';

                if (!name) continue;

                const key = normalize(name);

                leagues.set(key, {
                    id: league.idLeague || '',
                    name,
                    country: league.strCountry || country,
                    sport: league.strSport || 'Soccer',
                    badge: league.strBadge || '',
                    logo: league.strLogo || '',
                    alternate: league.strLeagueAlternate || '',
                    source: 'TheSportsDB'
                });
            }

            sources.push('TheSportsDB');
        }

        // FOOTBALL-DATA.ORG LEAGUES

        if (results[1].status === 'fulfilled') {
            const list = results[1].value.competitions || [];

            for (const competition of list) {
                const areaName = competition.area?.name || '';
                const areaCode = competition.area?.code || '';

                if (
                    normalize(areaName) !== normalize(country) &&
                    normalize(areaCode) !== normalize(country)
                ) {
                    continue;
                }

                const name = competition.name || '';

                if (!name) continue;

                const key = normalize(name);
                const existing = leagues.get(key);

                leagues.set(key, {
                    id: competition.id,
                    code: competition.code || '',
                    name,
                    country: areaName,
                    sport: 'Soccer',
                    badge: competition.emblem || '',
                    logo: competition.emblem || '',
                    alternate: '',
                    type: competition.type || '',

                    source: existing
                        ? 'TheSportsDB + Football-Data.org'
                        : 'Football-Data.org'
                });
            }

            sources.push('Football-Data.org');
        }

        const list = [...leagues.values()]
            .sort((a, b) => a.name.localeCompare(b.name));

        res.json({
            country,
            total: list.length,
            leagues: list,
            sources,
            partial: results.some(
                result => result.status === 'rejected'
            )
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// WORLD TEAM SEARCH
// --------------------------------------------------

app.get('/api/world/teams', async (req, res) => {
    try {
        const name = String(
            req.query.name || ''
        ).trim();

        if (!name) {
            return res.status(400).json({
                error: 'Please provide a team name.'
            });
        }

        const data = await cached(
            `teams-${normalize(name)}`,
            3600000,
            () => sportsData(
                `searchteams.php?t=${encodeURIComponent(name)}`
            )
        );

        const teams = (data.teams || []).map(t => ({
            id: t.idTeam,
            name: t.strTeam,
            shortName: t.strTeamShort || '',
            country: t.strCountry || '',
            league: t.strLeague || '',
            sport: t.strSport || '',
            stadium: t.strStadium || '',
            badge: t.strBadge || '',
            logo: t.strLogo || ''
        }));

        res.json({
            total: teams.length,
            teams
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// WORLD TEAM PROFILE
// --------------------------------------------------

app.get('/api/world/team/:id', async (req, res) => {
    try {
        const id = String(req.params.id);

        const data = await cached(
            `world-team-${id}`,
            3600000,
            () => sportsData(
                `lookupteam.php?id=${encodeURIComponent(id)}`
            )
        );

        const t = data.teams?.[0];

        if (!t) {
            return res.status(404).json({
                error: 'Team not found.'
            });
        }

        res.json({
            id: t.idTeam,
            name: t.strTeam,
            shortName: t.strTeamShort || '',
            country: t.strCountry || '',
            league: t.strLeague || '',
            sport: t.strSport || '',
            founded: t.intFormedYear || '',
            stadium: t.strStadium || '',
            description: t.strDescriptionEN || '',
            badge: t.strBadge || '',
            logo: t.strLogo || '',
            banner: t.strBanner || '',
            website: t.strWebsite || '',
            facebook: t.strFacebook || '',
            instagram: t.strInstagram || '',
            coach: t.strManager || '',

            // FRONTEND COMPATIBILITY

            strTeam: t.strTeam,
            strBadge: t.strBadge || '',
            strCountry: t.strCountry || '',
            strLeague: t.strLeague || '',
            strStadium: t.strStadium || '',
            strManager: t.strManager || '',
            strDescriptionEN: t.strDescriptionEN || ''
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// WORLD TEAM PLAYERS
// --------------------------------------------------

app.get('/api/world/team/:id/players', async (req, res) => {
    try {
        const id = String(req.params.id);

        const data = await cached(
            `world-players-${id}`,
            3600000,
            () => sportsData(
                `lookup_all_players.php?id=${encodeURIComponent(id)}`
            )
        );

        const players = (data.player || []).map(p => ({
            id: p.idPlayer,
            name: p.strPlayer || '',
            nationality: p.strNationality || '',
            position: p.strPosition || '',
            number: p.strNumber || '',
            dateOfBirth: p.dateBorn || '',
            photo: p.strThumb || '',

            strPlayer: p.strPlayer || '',
            strPosition: p.strPosition || '',
            strNationality: p.strNationality || ''
        }));

        res.json({
            teamId: id,
            total: players.length,
            players
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// FOOTBALL NEWS - BBC SPORT
// --------------------------------------------------

app.get('/api/news', async (req, res) => {
    try {
        const news = await cached(
            'football-news',
            900000,
            async () => {
                const response = await fetch(NEWS_RSS, {
                    signal: AbortSignal.timeout(15000)
                });

                if (!response.ok) {
                    throw new Error(
                        `News request failed: ${response.status}`
                    );
                }

                const xml = await response.text();

                const items = xml.match(
                    /<item\b[^>]*>[\s\S]*?<\/item>/gi
                ) || [];

                return items.map(item => {
                    function getTag(tag) {
                        const regex = new RegExp(
                            `<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`,
                            'i'
                        );

                        const match = item.match(regex);

                        return match
                            ? cleanText(match[1])
                            : '';
                    }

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
            success: true,
            total: news.length,
            news
        });

    } catch (error) {
        console.error('BBC News Error:', error.message);

        res.status(502).json({
            success: false,
            error: 'Unable to load football news.',
            details: error.message,
            total: 0,
            news: []
        });
    }
});

// --------------------------------------------------
// FOOTBALL-DATA.ORG AREAS
// --------------------------------------------------

app.get('/api/areas', async (req, res) => {
    try {
        const data = await cached(
            'football-areas',
            86400000,
            () => footballData('/areas')
        );

        res.json({
            total: (data.areas || []).length,
            areas: data.areas || []
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// MATCHES
// --------------------------------------------------

app.get('/api/matches', async (req, res) => {
    try {
        const dateFrom = String(req.query.dateFrom || '');
        const dateTo = String(req.query.dateTo || '');
        const competition = String(req.query.competition || '');

        const params = new URLSearchParams();

        if (dateFrom) {
            params.set('dateFrom', dateFrom);
        }

        if (dateTo) {
            params.set('dateTo', dateTo);
        }

        if (competition) {
            params.set('competitions', competition);
        }

        const query = params.toString();

        const endpoint = `/matches${
            query ? `?${query}` : ''
        }`;

        const data = await cached(
            `matches-${query}`,
            60000,
            () => footballData(endpoint)
        );

        const matches = (data.matches || []).map(m => {
            const home = {
                id: m.homeTeam?.id,
                name: m.homeTeam?.name || 'Home',
                crest: m.homeTeam?.crest || ''
            };

            const away = {
                id: m.awayTeam?.id,
                name: m.awayTeam?.name || 'Away',
                crest: m.awayTeam?.crest || ''
            };

            const score = {
                fullTime: {
                    home: m.score?.fullTime?.home,
                    away: m.score?.fullTime?.away
                }
            };

            const competitionInfo = {
                name: m.competition?.name || '',
                code: m.competition?.code || ''
            };

            return {
                id: m.id,

                competition: competitionInfo,
                competitionName: competitionInfo.name,
                code: competitionInfo.code,

                utcDate: m.utcDate,
                status: m.status,
                minute: m.minute || null,
                matchday: m.matchday,

                homeTeam: home,
                awayTeam: away,
                score,

                // BACKWARD COMPATIBILITY

                home: home.name,
                away: away.name,

                homeScore: score.fullTime.home,
                awayScore: score.fullTime.away,

                homeTeamId: home.id,
                awayTeamId: away.id,

                homeCrest: home.crest,
                awayCrest: away.crest
            };
        });

        res.json({
            total: matches.length,
            matches
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// LEAGUE STANDINGS
// --------------------------------------------------

app.get('/api/standings/:code', async (req, res) => {
    try {
        const code = String(
            req.params.code
        ).toUpperCase();

        const data = await cached(
            `standings-${code}`,
            900000,
            () => footballData(
                `/competitions/${encodeURIComponent(code)}/standings`
            )
        );

        const originalTable =
            data.standings?.find(s => s.type === 'TOTAL')?.table ||
            data.standings?.[0]?.table ||
            [];

        const table = originalTable.map(row => ({
            position: row.position,

            team: row.team?.name || '',
            teamId: row.team?.id,
            crest: row.team?.crest || '',

            played: row.playedGames,
            playedGames: row.playedGames,

            won: row.won,

            draw: row.draw,
            drawn: row.draw,

            lost: row.lost,

            goalsFor: row.goalsFor,
            goalsAgainst: row.goalsAgainst,
            goalDifference: row.goalDifference,
            points: row.points
        }));

        res.json({
            competition: data.competition,
            table,

            standings: [{
                type: 'TOTAL',
                table
            }]
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// TOP SCORERS
// --------------------------------------------------

app.get('/api/scorers/:code', async (req, res) => {
    try {
        const code = String(
            req.params.code
        ).toUpperCase();

        const data = await cached(
            `scorers-${code}`,
            900000,
            () => footballData(
                `/competitions/${encodeURIComponent(code)}/scorers`
            )
        );

        res.json(data);

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// FOOTBALL-DATA.ORG TEAM DETAILS
// --------------------------------------------------

app.get('/api/teams/:id', async (req, res) => {
    try {
        const id = String(req.params.id);

        const data = await cached(
            `team-${id}`,
            3600000,
            () => footballData(
                `/teams/${encodeURIComponent(id)}`
            )
        );

        res.json(data);

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// MATCH DETAILS
// --------------------------------------------------

app.get('/api/match/:id', async (req, res) => {
    try {
        const id = String(req.params.id);

        const data = await cached(
            `match-${id}`,
            60000,
            () => footballData(
                `/matches/${encodeURIComponent(id)}`
            )
        );

        // FOOTBALL-DATA.ORG RETURNS THE MATCH DIRECTLY

        const m = data.match || data;

        if (!m || !m.id) {
            return res.status(404).json({
                error: 'Match not found.'
            });
        }

        res.json({
            id: m.id,
            competition: m.competition,
            utcDate: m.utcDate,
            status: m.status,
            minute: m.minute || null,
            venue: m.venue || '',

            homeTeam: {
                id: m.homeTeam?.id,
                name: m.homeTeam?.name || '',
                crest: m.homeTeam?.crest || '',
                formation: m.homeTeam?.formation || '',
                coach: m.homeTeam?.coach || null,
                lineup: m.homeTeam?.lineup || [],
                bench: m.homeTeam?.bench || [],
                statistics: m.homeTeam?.statistics || {}
            },

            awayTeam: {
                id: m.awayTeam?.id,
                name: m.awayTeam?.name || '',
                crest: m.awayTeam?.crest || '',
                formation: m.awayTeam?.formation || '',
                coach: m.awayTeam?.coach || null,
                lineup: m.awayTeam?.lineup || [],
                bench: m.awayTeam?.bench || [],
                statistics: m.awayTeam?.statistics || {}
            },

            score: m.score || {},
            goals: m.goals || [],
            bookings: m.bookings || [],
            substitutions: m.substitutions || [],
            referees: m.referees || []
        });

    } catch (error) {
        handleError(res, error);
    }
});

// --------------------------------------------------
// UNKNOWN API ROUTES
// --------------------------------------------------

app.use('/api', (req, res) => {
    res.status(404).json({
        error: 'API endpoint not found.',
        path: req.path
    });
});

// --------------------------------------------------
// FRONTEND
// --------------------------------------------------

app.get(/.*/, (req, res) => {
    res.sendFile(
        path.join(__dirname, 'public', 'index.html')
    );
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, () => {
    console.log(
        `HABENSCORE v3.2 running on port ${PORT}`
    );
});
