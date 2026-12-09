const { ContractStatus, GameType, LeagueStatus, MatchType, TransactionType } = require(`@prisma/client`);
const { prisma } = require(`../../../prisma/prismadb`);
const { ACTIVE_SUB_WINDOW_MS } = require(`./activeSubWindow`);

const MATCH_FIELDS = { matchID: true, matchDay: true, dateScheduled: true, home: true, away: true };
const MAX_MAPS = { [MatchType.PRE_SEASON]: 2, [MatchType.BO2]: 2, [MatchType.BO3]: 3, [MatchType.BO5]: 5 };

/** @typedef {Pick<import('@prisma/client').Matches, keyof typeof MATCH_FIELDS>} SubMatch */

/**
 * Check whether a fixture can still use a substitute. A best-of series ends once either team clinches it.
 * @param {SubMatch & { matchType: import('@prisma/client').MatchType, Games: { winner: number | null }[] }} match The fixture and its valid submitted maps.
 * @returns {boolean} Whether the fixture can still play another map.
 */
function hasMapsLeft(match) {
	const maxMaps = MAX_MAPS[match.matchType];
	if (match.Games.length >= maxMaps) return false;
	if (maxMaps === 2) return true;
	const winsNeeded = (maxMaps + 1) / 2;
	return [match.home, match.away].every(team => match.Games.filter(game => game.winner === team).length < winsNeeded);
}

/**
 * Read the fixture ID from a substitution transaction's JSON details.
 * @param {string | null} details The stored transaction details.
 * @returns {number | null} The stored integer match ID, if present.
 */
function readMatchID(details) {
	try {
		const matchID = JSON.parse(details)?.matchID;
		return Number.isInteger(matchID) ? matchID : null;
	} catch {
		return null;
	}
}

/**
 * Link an older substitution to a fixture using submitted maps during the contract, with the schedule as a fallback.
 * @param {Pick<import('@prisma/client').Transaction, 'team' | 'date'>} entry The historical substitution.
 * @param {{ team: number | null, Game: { datePlayed: Date, Match: SubMatch } }[]} played The player's submitted maps in this season.
 * @param {SubMatch[]} fixtures The fixtures available for schedule matching.
 * @returns {SubMatch | null} The fixture if there is an unambiguous match.
 */
function inferLegacyMatch(entry, played, fixtures) {
	const start = entry.date.getTime();
	const appearances = played.filter(stat =>
		stat.team === entry.team &&
		stat.Game.datePlayed >= entry.date && stat.Game.datePlayed.getTime() <= start + ACTIVE_SUB_WINDOW_MS
	);
	const matchIDs = new Set(appearances.map(stat => stat.Game.Match.matchID));
	if (matchIDs.size !== 0) return matchIDs.size === 1 ? appearances[0].Game.Match : null;

	const candidates = fixtures.filter(match =>
		(match.home === entry.team || match.away === entry.team) &&
		Math.abs(match.dateScheduled.getTime() - start) <= ACTIVE_SUB_WINDOW_MS
	);
	return candidates.length === 1 ? candidates[0] : null;
}

/**
 * Infer the receiving team's fixture and check the player's match-day history.
 * @param {object} options The incoming player, destination, and current season.
 * @param {string} options.userID The substitute's internal player ID.
 * @param {Pick<import('@prisma/client').Status, 'leagueStatus' | 'contractStatus'> | null} options.status The player's current status.
 * @param {import('@prisma/client').Teams} options.team The receiving team.
 * @param {number} options.season The league's current season.
 * @param {number} [options.matchID] The fixture shown on the preview, when confirming.
 * @param {Date} [options.now] The reference time for the substitution window. Defaults to the current time.
 * @param {import('@prisma/client').Prisma.TransactionClient} [options.db] The client used for eligibility reads.
 * @returns {Promise<{ match?: SubMatch, error?: string }>} The eligible fixture or a message explaining why the request was rejected.
 */
async function checkSubEligibility({ userID, status, team, season, matchID, now = new Date(), db = prisma }) {
	const isRFA = status?.leagueStatus === LeagueStatus.RESTRICTED_FREE_AGENT;
	if (!isRFA && status?.leagueStatus !== LeagueStatus.FREE_AGENT) {
		return { error: `This player is not a Free Agent/Restricted Free Agent and cannot be signed to ${team.name}!` };
	}
	if (status.contractStatus === ContractStatus.ACTIVE_SUB) {
		return { error: `This player is already an active sub and cannot sign another temporary contract!` };
	}

	// The temporary contract identifies the upcoming fixture or a series already underway.
	const fixtures = await db.matches.findMany({
		where: {
			season,
			home: { not: null },
			away: { not: null },
			OR: [{ home: team.id }, { away: team.id }],
			dateScheduled: {
				gte: new Date(now.getTime() - ACTIVE_SUB_WINDOW_MS),
				lte: new Date(now.getTime() + ACTIVE_SUB_WINDOW_MS),
			},
		},
		select: {
			...MATCH_FIELDS,
			matchType: true,
			Games: { where: { gameType: { not: GameType.INVALID } }, select: { winner: true } },
		},
	});
	const openMatches = fixtures.filter(hasMapsLeft);
	if (openMatches.length > 1) return { error: `There is more than one open fixture for ${team.name} in the sub window, so I can't identify the match.` };
	const [match] = openMatches;
	if (!match || (matchID != null && match.matchID !== matchID)) {
		return { error: matchID == null
			? `I couldn't find an open scheduled match for ${team.name} in the sub window.`
			: `The scheduled match changed after the preview. Run /transactions sub again.` };
	}
	if (match.matchDay == null) {
		if (match.matchType === MatchType.PRE_SEASON) return { match };
		return { error: `The scheduled match for ${team.name} is missing a match-day number.` };
	}

	const [played, history] = await Promise.all([
		db.playerStats.findMany({
			where: { userID, Game: { gameType: { notIn: [GameType.INVALID, GameType.COMBINE] }, Match: { season } } },
			select: { team: true, Game: { select: { datePlayed: true, Match: { select: MATCH_FIELDS } } } },
		}),
		db.transaction.findMany({
			where: { userID, season, type: { in: [TransactionType.SUB, TransactionType.UNSUB] }, team: { not: null } },
			orderBy: { id: `desc` },
			select: { type: true, date: true, team: true, franchise: true, details: true },
		}),
	]);
	const playedMatches = new Set(played.map(stat => stat.Game.Match.matchID));
	if (played.some(({ Game }) => Game.Match.matchDay === match.matchDay && Game.Match.matchID !== match.matchID)) {
		return { error: `This player has already played in another match on Match Day ${match.matchDay}.` };
	}

	const assignments = history.filter(entry => entry.type === TransactionType.SUB);
	const recordedIDs = assignments.map(entry => readMatchID(entry.details)).filter(id => id != null);
	const legacyTeams = assignments.filter(entry => readMatchID(entry.details) == null).map(entry => entry.team);
	const historicalMatches = assignments.length === 0 ? [] : await db.matches.findMany({
		where: {
			season,
			OR: [{ matchID: { in: recordedIDs } }, { home: { in: legacyTeams } }, { away: { in: legacyTeams } }],
		},
		select: MATCH_FIELDS,
	});
	const matchesByID = new Map(historicalMatches.map(fixture => [fixture.matchID, fixture]));

	const nextEventByTeam = new Map();
	for (const entry of history) {
		const nextEvent = nextEventByTeam.get(entry.team);
		nextEventByTeam.set(entry.team, entry);
		if (entry.type !== TransactionType.SUB) continue;

		const recordedID = readMatchID(entry.details);
		const prior = recordedID == null ? inferLegacyMatch(entry, played, historicalMatches) : matchesByID.get(recordedID);
		if (prior?.matchDay == null || prior.matchID === match.matchID) continue;

		// An assignment withdrawn before kickoff still counts if the player actually played.
		if (nextEvent?.type === TransactionType.UNSUB && nextEvent.date <= prior.dateScheduled && !playedMatches.has(prior.matchID)) continue;

		if (prior.matchDay === match.matchDay) {
			return { error: `This player is already assigned to another match on Match Day ${match.matchDay}.` };
		}
		// Reschedules can make either adjacent match day happen first.
		if (isRFA && entry.franchise === team.franchise && Math.abs(prior.matchDay - match.matchDay) === 1) {
			return { error: `Restricted free agents cannot sub for the same franchise on consecutive match days. This player has a substitution for that franchise on Match Day ${prior.matchDay}.` };
		}
	}
	return { match };
}

module.exports = { checkSubEligibility };
