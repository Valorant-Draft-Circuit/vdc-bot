const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, time, TimestampStyles } = require(`discord.js`);
const { ChatInputCommandInteraction, GuildMember } = require(`discord.js`);


const { Franchise, Player, Team, Transaction, ControlPanel } = require(`../../../../prisma`);
const { CHANNELS, TransactionsNavigationOptions } = require(`../../../../utils/enums`);
const { LeagueStatus, ContractStatus, TransactionType, Prisma } = require("@prisma/client");
const { tierLabel } = require(`../../../helpers/transactions/formatTeam`);
const { ACTIVE_SUB_WINDOW_MS } = require(`../../../helpers/transactions/activeSubWindow`);

/**
 * Calculate the team's MMR before and after a substitution and verify against the MMR cap.
 * @param {import('@prisma/client').Teams} team The team receiving the substitute.
 * @param {NonNullable<Awaited<ReturnType<typeof Player.getBy>>>} subIn The incoming player's record with effective MMR.
 * @param {Pick<import('@prisma/client').User, 'id'>} subOut The outgoing player's database record.
 * @returns {Promise<{ oldMMR?: Prisma.Decimal, newMMR?: Prisma.Decimal, mmrCap?: number, error?: string }>}
 * The preview totals and cap if valid, or a message explaining why the check failed.
 */
async function getSubMMR(team, subIn, subOut) {
	// Active subs occupy roster slots while the players they replaced are marked SUBBED_OUT.
	const roster = (await Team.getRosterBy({ id: team.id })).roster
		.filter(player => [ContractStatus.SIGNED, ContractStatus.ACTIVE_SUB].includes(player.Status?.contractStatus));
	const remainingPlayers = roster.filter(player => player.id !== subOut.id);

	if (remainingPlayers.length > 4) {
		return { error: `There was an error calculating the number of rostered/subbed players. Please try again.` };
	}

	const remainingRatings = remainingPlayers.map(player => player.PrimaryRiotAccount?.MMR?.mmrEffective);
	const subMMR = subIn.PrimaryRiotAccount?.MMR?.mmrEffective;
	const mmrCap = (await ControlPanel.getMMRCaps(`TEAM`))[team.tier];
	if (!Number.isFinite(mmrCap) || !Number.isFinite(subMMR) || !remainingRatings.every(Number.isFinite)) {
		return { error: `The team's MMR or tier cap is missing. The substitution could not be checked.` };
	}

	// MMRs should be integers but the database can store them as decimals, so use Prisma.Decimal to avoid floating-point errors.
	const remainingMMR = remainingRatings.reduce((total, rating) => total.plus(rating), new Prisma.Decimal(0));
	const newMMR = remainingMMR.plus(subMMR);
	if (newMMR.gt(mmrCap)) {
		const availableMMR = new Prisma.Decimal(mmrCap).minus(remainingMMR);
		return { error: `This player cannot sub for ${team.name} because the total MMR goes over the cap!\nAvailable MMR: ${availableMMR}\nSub MMR: ${subMMR}` };
	}

	const outgoingMMR = roster.find(player => player.id === subOut.id)?.PrimaryRiotAccount?.MMR?.mmrEffective;
	return { oldMMR: remainingMMR.plus(outgoingMMR ?? 0), newMMR, mmrCap };
}

/**
 * Validate a substitution request and show the confirmation preview.
 * @param {ChatInputCommandInteraction<'cached'>} interaction The deferred slash-command interaction.
 * @param {GuildMember} subIn The incoming substitute.
 * @param {GuildMember} subOut The player being replaced.
 * @returns {Promise<import('discord.js').Message>} The preview or validation error reply.
 */
async function requestSub(interaction, subIn, subOut) {
	const subInData = await Player.getBy({ discordID: subIn.id });
	const subOutData = await Player.getBy({ discordID: subOut.id });

	if (subInData == null) return await interaction.editReply(`The player you're trying to sub in doesn't exist in the database!`);
	if (subOutData == null) return await interaction.editReply(`The player you're trying to sub out doesn't exist in the database!`);
	if (subOutData.team == null) return await interaction.editReply(`The player you're trying to sub out isn't on a team!`);
	if (subInData.PrimaryRiotAccount == null) return await interaction.editReply(`The player you're trying to sub in doesn't have a linked Riot account & cannot be subbed in!`);


	const team = await Team.getBy({ id: subOutData.team });
	const { error, oldMMR, newMMR, mmrCap } = await getSubMMR(team, subInData, subOutData);
	if (error) return await interaction.editReply(error);
	const franchise = await Franchise.getBy({ id: team.franchise });
	const unsubTime = Math.round(Date.now() / 1000) + ACTIVE_SUB_WINDOW_MS / 1000;

	// checks
	if (![LeagueStatus.FREE_AGENT, LeagueStatus.RESTRICTED_FREE_AGENT].includes(subInData.Status.leagueStatus)) return await interaction.editReply(`This player is not a Free Agent/Restricted Free Agent and cannot be signed to ${team.name}!`);
	if (subInData.Status.contractStatus === ContractStatus.ACTIVE_SUB) return await interaction.editReply(`This player is already an active sub and cannot sign another temporary contract!`);

	// create the base embed
	const embed = new EmbedBuilder({
		author: { name: `VDC Transactions Manager` },
		description: `Are you sure you perform the following action?`,
		color: 0xe92929,
		fields: [
			{
				name: `\u200B`,
				value: `**Transaction**\n\`  Player Tag: \`\n\`   Player ID: \`\n\`         MMR: \`\n\`        Team: \`\n\`   Franchise: \`\n\`  Unsub Time: \`\n\` Sub Out Tag: \`\n\`  Sub Out ID: \``,
				inline: true,
			},
			{
				name: `\u200B`,
				value: `SUB\n${subIn}\n\`${subIn.id}\`\n\`${oldMMR} => ${newMMR} / ${mmrCap}\`\n${team.name}\n${franchise.name}\n${time(unsubTime, TimestampStyles.ShortTime)} (${time(unsubTime, TimestampStyles.RelativeTime)})\n${subOut}\n\`${subOut.id}\``,
				inline: true,
			},
		],
		footer: { text: `Transactions — Sub` },
	});

	const cancel = new ButtonBuilder({
		customId: `transactions_${TransactionsNavigationOptions.CANCEL}`,
		label: `Cancel`,
		style: ButtonStyle.Danger,
	});

	const confirm = new ButtonBuilder({
		customId: `transactions_${TransactionsNavigationOptions.SUB_CONFIRM}`,
		label: `Confirm`,
		style: ButtonStyle.Success,
	});

	// create the action row, add the component to it & then editReply with all the data
	const subrow = new ActionRowBuilder({ components: [cancel, confirm] });
	return await interaction.editReply({ embeds: [embed], components: [subrow] });
}

/**
 * Apply the substitution from the preview and announce the result.
 * @param {import('discord.js').ButtonInteraction<'cached'>} interaction The deferred Confirm button interaction.
 * @returns {Promise<import('discord.js').Message | void>} An error reply if confirmation fails.
 */
async function confirmSub(interaction) {
	const data = interaction.message.embeds[0].fields[1].value
		.replaceAll(`\``, ``)
		.split(`\n`);
	const playerID = data[2];
	const subbedOutDiscordID = data[8];

	const player = await Player.getBy({ discordID: playerID });
	const subbedOutPlayer = await Player.getBy({ discordID: subbedOutDiscordID });
	const playerIGN = await Player.getIGNby({ discordID: playerID });
	const team = await Team.getBy({ name: data[4] });
	const franchise = await Franchise.getBy({ name: data[5] });

	if (!team || !player || subbedOutPlayer?.team !== team.id) {
		return await interaction.editReply(`The roster changed during exeuction of this command. Re-run the command and try again.`);
	}
	const playerTag = playerIGN.split(`#`)[0];
	const guildMember = await interaction.guild.members.fetch(playerID);

	// Roster status, player MMR, and the tier cap can change while the preview is open.
	const { error } = await getSubMMR(team, player, subbedOutPlayer);
	if (error) return await interaction.editReply(error);

	// auto-unsub is dated from the SUB row, so record it first: if it fails, abort before anything commits
	try {
		await Transaction.log({
			type: TransactionType.SUB,
			userID: player.id,
			teamID: team.id,
			franchiseID: franchise.id,
			tier: team.tier,
			details: { subbedOutID: subbedOutPlayer.id },
		});
	} catch (error) {
		logger.log(`ERROR`, `Failed to record SUB transaction; aborting sub`, error.stack);
		return await interaction.editReply(`There was an error while recording the substitution. No changes were made.`);
	}

	const updatedPlayer = await Transaction.sub({ userID: player.id, teamID: team.id, tier: team.tier });
	if (updatedPlayer.team !== team.id) return await interaction.editReply(`There was an error while attempting to sub the player. The database was not updated.`);

	await Transaction.markSubbedOut(subbedOutPlayer.id);

	const embed = interaction.message.embeds[0];
	const embedEdits = new EmbedBuilder(embed);
	embedEdits.setDescription(`This operation was successfully completed.`);
	embedEdits.setFields([]);
	await interaction.message.edit({ embeds: [embedEdits], components: [] });

	// create the base embed
	const announcement = new EmbedBuilder({
		author: { name: `VDC Transactions Manager` },
		description: `${guildMember} (${playerTag}) has signed a temporary contract with ${franchise.name}!`,
		thumbnail: {
			url: `https://uni-objects.nyc3.cdn.digitaloceanspaces.com/vdc/team-logos/${franchise.logoFileName}`,
		},
		color: 0xe92929,
		fields: [
			{
				name: `Franchise`,
				value: `<${franchise.Brand.discordEmote}> ${franchise.name}`,
				inline: true,
			},
			{
				name: `Team`,
				value: team.name,
				inline: true,
			},
			{
				name: `Tier`,
				value: tierLabel(team.tier),
				inline: true,
			}
		],
		footer: { text: `Transactions — Sub` },
		timestamp: Date.now(),
	});

	await interaction.deleteReply();
	const transactionsChannel = await interaction.guild.channels.fetch(CHANNELS.TRANSACTIONS);
	await transactionsChannel.send({ embeds: [announcement] });

	// auto-unsub is handled by the subExpiry worker, dated from this SUB transaction
}
module.exports = {
	requestSub: requestSub,
	confirmSub: confirmSub,
};
