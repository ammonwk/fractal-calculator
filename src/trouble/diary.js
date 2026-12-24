// What has happened on this page lately. When something goes wrong on somebody's phone, this is all
// there is to go by, so it's sent along with the report.
const LENGTH = 60;

const entries = [];

/** Writes down that something happened, with whatever may help to understand it. */
export function note(what, details) {
    entries.push([Math.round(performance.now()), what, ...(details === undefined ? [] : [details])]);
    if (entries.length > LENGTH) entries.shift();
}

/** The latest entries, oldest first: [ms since the page opened, what, details]. */
export const diary = () => [...entries];
