// Talking to the server.

export class ApiError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

async function request(url, body, extra) {
    const options = body && {
        ...extra,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    };
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new ApiError(data.error || `${url} failed`, response.status);
    return data;
}

/** Saves a fractal and resolves to its id. */
export const saveFractal = async (fractal) =>
    (await request('/api/saveFractal', { encodedState: btoa(JSON.stringify(fractal)) })).id;

export const loadFractal = async (id) => JSON.parse(atob((await request(`/api/loadFractal/${id}`)).encodedState));

/** The id of a fractal from the pool of good ones. */
export const randomFractalId = async () => (await request('/api/randomFractal')).id;

/** What an AI would call a picture, given as a data URL. */
export const nameFractal = async (imageData) => (await request('/api/getFractalName', { imageData })).name;

/** Tells that something went wrong. Goes through even if the page is on its way out. */
export const sendReport = (body) => request('/api/trouble', { report: JSON.stringify(body) }, { keepalive: true });

/** Counts that somebody did something. `again` says whether they have been here on an earlier day. */
export const sendUsage = (what, again) => request('/api/usage', { what, again }, { keepalive: true });

// ---- for the admin page ----

/** Resolves to [{_id: day, opened, explored, ...}], newest first. */
export const listUsage = async (password) => (await request('/api/admin/getUsage', { password })).days;

/** Resolves to [{id, createdAt, isInRandomPool}], newest first. */
export const listFractals = async (password) => (await request('/api/admin/getAllFractals', { password })).fractals;

export const setInRandomPool = (password, fractalId, wanted) =>
    request(`/api/admin/${wanted ? 'addToRandomPool' : 'removeFromRandomPool'}`, { password, fractalId });
