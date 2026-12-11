const { ApplicationCommandType, InteractionContextType, PermissionFlagsBits } = require(`discord.js`);

/** Right-click a message → Apps → New Kaneo task */
/** @type {import('discord.js').RESTPostAPIApplicationCommandsJSONBody} */
module.exports = {
    name: `New Kaneo task`,
    type: ApplicationCommandType.Message,
    contexts: [InteractionContextType.Guild],
    default_member_permissions: !Boolean(Number(process.env.PROD)) ? `0x0` : PermissionFlagsBits.Administrator,
};
