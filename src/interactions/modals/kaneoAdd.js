const { ModalSubmitInteraction, MessageFlags } = require(`discord.js`);

const { getKaneo } = require(`../../helpers/kaneo/api`);
const { KANEO_TEXT, parseTicketId } = require(`../../helpers/kaneo/format`);
const { findTasksByTicketId } = require(`../../helpers/kaneo/resolve`);
const { FIELDS, senderName, submitPopup } = require(`../../helpers/kaneo/popups`);

module.exports = {

    /** The "Add to Kaneo task" popup; custom ID `kaneoAdd-<channelId>-<messageId>` */
    id: `kaneoAdd`,

    async execute(/** @type ModalSubmitInteraction */ interaction, channelId, messageId) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const kaneo = getKaneo();
        if (!kaneo) return await interaction.editReply(KANEO_TEXT.notConfigured);

        const raw = interaction.fields.getTextInputValue(FIELDS.ticket).trim();
        const ticket = parseTicketId(raw);
        if (!ticket) return await interaction.editReply(`\`${raw}\` isn't a task ID. Use the form BOT-1.`);

        return await submitPopup(interaction, kaneo, {
            action: `add`,
            label: ticket,
            request: { channelId, messageId, note: interaction.fields.getTextInputValue(FIELDS.note), senderName: senderName(interaction), ticket },
            find: () => findTasksByTicketId(kaneo.api, ticket),
            notFound: `Couldn't find ${ticket} in any workspace the bot's Kaneo account can see.`,
        });
    }
};
