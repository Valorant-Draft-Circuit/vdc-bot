const { ModalSubmitInteraction, MessageFlags } = require(`discord.js`);

const { getKaneo } = require(`../../helpers/kaneo/api`);
const { KANEO_TEXT, parseProjectKey } = require(`../../helpers/kaneo/format`);
const { findProjectsByKey } = require(`../../helpers/kaneo/resolve`);
const { FIELDS, senderName, submitPopup } = require(`../../helpers/kaneo/popups`);

module.exports = {

    /** The "New Kaneo task" popup; custom ID `kaneoNew-<channelId>-<messageId>` */
    id: `kaneoNew`,

    async execute(/** @type ModalSubmitInteraction */ interaction, channelId, messageId) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const kaneo = getKaneo();
        if (!kaneo) return await interaction.editReply(KANEO_TEXT.notConfigured);

        const raw = interaction.fields.getTextInputValue(FIELDS.project).trim();
        const key = parseProjectKey(raw);
        if (!key) return await interaction.editReply(`\`${raw}\` isn't a project key. Use the form BOT.`);

        return await submitPopup(interaction, kaneo, {
            action: `new`,
            label: key,
            request: {
                channelId,
                messageId,
                note: interaction.fields.getTextInputValue(FIELDS.note),
                senderName: senderName(interaction),
                title: interaction.fields.getTextInputValue(FIELDS.title).trim(),
            },
            find: () => findProjectsByKey(kaneo.api, key),
            notFound: `No project with the key ${key} in any workspace the bot's Kaneo account can see.`,
        });
    }
};
