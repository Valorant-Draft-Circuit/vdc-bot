/**
 * A small client for the Kaneo REST API (https://pm.vdc.gg/api), covering only what the
 * "send a Discord message to Kaneo" actions need. Requests authenticate with the bot's Kaneo
 * account API key, which reaches every workspace that account belongs to.
 */

class KaneoError extends Error {
    /**
     * @param {number} status HTTP status Kaneo answered with
     * @param {?string} code Kaneo's UPPER_SNAKE_CASE error code, when it sent one
     * @param {string} [message]
     */
    constructor(status, code, message) {
        super(message ?? `Kaneo request failed with status ${status}`);
        this.name = `KaneoError`;
        this.status = status;
        this.code = code ?? null;
    }
}

/**
 * Kaneo settings from the environment
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {?{ apiUrl: string, apiKey: string, webUrl: string }} null unless KANEO_API_URL and KANEO_API_KEY are set
 */
function kaneoConfig(env = process.env) {
    const apiUrl = env.KANEO_API_URL?.trim();
    const apiKey = env.KANEO_API_KEY?.trim();
    if (!apiUrl || !apiKey) return null;

    const strip = (url) => url.replace(/\/+$/, ``);
    try {
        return { apiUrl: strip(apiUrl), apiKey, webUrl: strip(env.KANEO_WEB_URL?.trim() || new URL(apiUrl).origin) };
    } catch {
        return null; // KANEO_API_URL isn't a URL
    }
}

/**
 * @param {{ apiUrl: string, apiKey: string, fetchImpl?: typeof fetch }} options
 */
function createKaneoApi({ apiUrl, apiKey, fetchImpl = globalThis.fetch }) {
    const enc = encodeURIComponent;

    async function request(method, path, { query, body } = {}) {
        let url = `${apiUrl}${path}`;
        const params = new URLSearchParams(Object.entries(query ?? {}).filter(([, value]) => value !== undefined && value !== null));
        if (params.size) url += `?${params}`;

        const headers = { Authorization: `Bearer ${apiKey}`, Accept: `application/json` };
        if (body !== undefined) headers[`Content-Type`] = `application/json`;

        const response = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text();
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            data = null;
        }

        if (!response.ok) throw new KaneoError(response.status, data?.code ?? null, data?.message ?? `Kaneo ${method} ${path} failed with status ${response.status}`);
        return data;
    }

    return {
        /** @returns {Promise<{ id: string, name: string, slug: string }[]>} */
        listWorkspaces: () => request(`GET`, `/workspace`),

        /** @param {string} workspaceId */
        listProjects: (workspaceId) => request(`GET`, `/project`, { query: { workspaceId } }),

        /**
         * Find a task by ticket ID (e.g. BOT-1). Kaneo answers 409 when the ID matches tasks in
         * several workspaces; that is thrown as a KaneoError so the caller can ask each workspace.
         * @param {string} ticketId
         * @param {string} [workspaceId]
         * @returns {Promise<?object>} the task, or null when no accessible task has this ID
         */
        async getTaskByTicketId(ticketId, workspaceId) {
            try {
                return await request(`GET`, `/task/by-ticket-id/${enc(ticketId)}`, { query: { workspaceId } });
            } catch (error) {
                if (error instanceof KaneoError && error.status === 404) return null;
                throw error;
            }
        },

        createComment: (taskId, content) => request(`POST`, `/comment/${enc(taskId)}`, { body: { content } }),

        /** New tasks go to the Backlog's Planned bucket with no priority */
        createTask: (projectId, { title, description }) =>
            request(`POST`, `/task/${enc(projectId)}`, { body: { title, description, priority: `no-priority`, status: `planned` } }),

        updateDescription: (taskId, description) => request(`PUT`, `/task/description/${enc(taskId)}`, { body: { description } }),

        addExternalLink: (taskId, { url, title }) => request(`POST`, `/external-link/task/${enc(taskId)}`, { body: { url, title } }),

        /** Only the comment's author (here, the bot's account) may delete it */
        deleteComment: (commentId) => request(`DELETE`, `/comment/${enc(commentId)}`),

        /** Permanent: also deletes the task's comments, labels and time entries */
        deleteTask: (taskId) => request(`DELETE`, `/task/${enc(taskId)}`),

        /** @returns {Promise<{ id: string, type: string, userId: ?string }[]>} everything that happened to a task, comments included */
        listActivity: (taskId) => request(`GET`, `/activity/${enc(taskId)}`),

        /**
         * Store an image in Kaneo for a task's comments or description: presign, upload the bytes
         * straight to storage (no Kaneo auth on that request), then finalize
         * @param {string} taskId
         * @param {{ filename: string, contentType: string, bytes: Buffer, surface: 'comment'|'description' }} image
         * @returns {Promise<string>} the URL Kaneo serves the image from
         */
        async uploadImage(taskId, { filename, contentType, bytes, surface }) {
            const meta = { filename, contentType, size: bytes.length, surface };
            const { key, uploadUrl, headers } = await request(`PUT`, `/task/image-upload/${enc(taskId)}`, { body: meta });

            const upload = await fetchImpl(uploadUrl, { method: `PUT`, headers: headers ?? {}, body: bytes });
            if (!upload.ok) throw new KaneoError(upload.status, null, `Image upload failed with status ${upload.status}`);

            const stored = await request(`POST`, `/task/image-upload/${enc(taskId)}/finalize`, { body: { key, ...meta } });
            return stored.url;
        },
    };
}

let kaneo;

/**
 * The configured Kaneo client, built on first use
 * @returns {?{ api: ReturnType<typeof createKaneoApi>, webUrl: string }} null when Kaneo isn't configured
 */
function getKaneo() {
    if (kaneo !== undefined) return kaneo;
    const config = kaneoConfig(process.env);
    kaneo = config ? { api: createKaneoApi(config), webUrl: config.webUrl } : null;
    return kaneo;
}

/**
 * The private reply for a failed send or undo
 * @param {unknown} error
 * @param {string} [unchanged] what the failure left as it was
 */
function describeKaneoError(error, unchanged = `Nothing was sent.`) {
    if (error instanceof KaneoError) {
        if (error.status === 401) return `Kaneo rejected the bot's API key. ${unchanged}`;
        if (error.status === 429) return `Kaneo is rate-limiting the bot. Try again in a minute. ${unchanged}`;
        return `Kaneo returned an error (${error.status}). ${unchanged}`;
    }
    return `Couldn't reach Kaneo. ${unchanged}`;
}

module.exports = { KaneoError, kaneoConfig, createKaneoApi, getKaneo, describeKaneoError };
