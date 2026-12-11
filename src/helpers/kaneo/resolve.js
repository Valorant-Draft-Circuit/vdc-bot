/**
 * Find what a typed ticket ID (BOT-1) or project key (BOT) points to, across every Kaneo workspace
 * the bot's account belongs to. More than one match means the caller has to ask which workspace.
 */

const { KaneoError } = require(`./api.js`);

/** @typedef {import('./format.js').TaskMatch} TaskMatch */
/** @typedef {import('./format.js').ProjectMatch} ProjectMatch */

/**
 * @param {ReturnType<import('./api.js').createKaneoApi>} api
 * @param {string} ticketId already normalized, e.g. TODO-3
 * @returns {Promise<TaskMatch[]>} one entry per workspace holding the ticket, in workspace order
 */
async function findTasksByTicketId(api, ticketId) {
    let task;
    try {
        task = await api.getTaskByTicketId(ticketId);
    } catch (error) {
        if (!(error instanceof KaneoError && error.status === 409)) throw error;

        // Kaneo says "more than one" without saying where, so ask each workspace
        const workspaces = await api.listWorkspaces();
        const found = await Promise.all(workspaces.map(async (workspace) => {
            try {
                return await api.getTaskByTicketId(ticketId, workspace.id);
            } catch (lookupError) {
                if (lookupError instanceof KaneoError && lookupError.status === 409) return null;
                throw lookupError;
            }
        }));
        return workspaces.flatMap((workspace, i) => (found[i] ? [{ workspace, task: found[i] }] : []));
    }

    if (!task) return [];
    const workspaces = await api.listWorkspaces();
    const workspace = workspaces.find((w) => w.id === task.workspaceId) ?? { id: task.workspaceId, name: `Kaneo`, slug: `` };
    return [{ workspace, task }];
}

/**
 * @param {ReturnType<import('./api.js').createKaneoApi>} api
 * @param {string} key already normalized, e.g. BOT
 * @returns {Promise<ProjectMatch[]>} every project whose slug is the key, in workspace order
 */
async function findProjectsByKey(api, key) {
    const workspaces = await api.listWorkspaces();
    const projects = await Promise.all(workspaces.map((workspace) => api.listProjects(workspace.id)));

    return workspaces.flatMap((workspace, i) => projects[i]
        .filter((project) => String(project.slug ?? ``).toUpperCase() === key)
        .map((project) => ({ workspace, project })));
}

module.exports = { findTasksByTicketId, findProjectsByKey };
