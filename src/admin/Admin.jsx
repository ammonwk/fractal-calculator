import { useCallback, useEffect, useMemo, useState } from 'react';
import { listFractals, listUsage, loadFractal, setInRandomPool } from '../api.js';
import { renderPreview } from '../engine/preview.js';
import { Segments, Spinner } from '../ui/parts.jsx';
import '../ui/ui.css';
import './admin.css';

const PER_PAGE = 16;
const PREVIEW = 320; // px
const COMPLAINTS = { 401: 'That’s not the password.', 429: 'Too many attempts. Wait a quarter of an hour.' };
const complaint = (error) => COMPLAINTS[error.status] || 'Something went wrong. Try again in a moment.';

function Login({ onEnter }) {
    const [password, setPassword] = useState('');
    const [problem, setProblem] = useState(null);
    const submit = async (e) => {
        e.preventDefault();
        try {
            onEnter(password, await listFractals(password));
        } catch (error) {
            setProblem(complaint(error));
        }
    };
    return (
        <form className="login" onSubmit={submit}>
            <label htmlFor="password">Password</label>
            <input
                id="password"
                type="password"
                autoComplete="current-password"
                autoFocus
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
            />
            {problem && <p role="alert">{problem}</p>}
            <button type="submit" className="main">
                Log in
            </button>
        </form>
    );
}

function Preview({ id }) {
    const [image, setImage] = useState(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let current = true;
        loadFractal(id)
            .then((saved) => current && renderPreview(saved, PREVIEW))
            .then((url) => current && setImage(url))
            .catch((error) => {
                console.error(`No preview of ${id}:`, error);
                if (current) setFailed(true);
            });
        return () => {
            current = false;
        };
    }, [id]);
    if (failed) return <span>No preview</span>;
    return image ? <img src={image} alt="" /> : <Spinner />;
}

function Card({ fractal: { id, createdAt, isInRandomPool }, onPool }) {
    const link = `/share/${id}`;
    return (
        <article>
            <a href={link} target="_blank" rel="noopener noreferrer">
                <Preview id={id} />
            </a>
            <time dateTime={createdAt}>
                {new Date(createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
            </time>
            <button type="button" onClick={() => navigator.clipboard.writeText(window.location.origin + link)}>
                Copy link
            </button>
            <button type="button" aria-pressed={isInRandomPool} onClick={() => onPool(id, !isInRandomPool)}>
                {isInRandomPool ? 'In the pool' : 'Add to pool'}
            </button>
        </article>
    );
}

/** How many people there have been this week. One who opens two pages counts twice. */
function Usage({ password }) {
    const [days, setDays] = useState(null);
    useEffect(() => {
        listUsage(password)
            .then(setDays)
            .catch((error) => console.error('No usage:', error));
    }, [password]);
    if (!days) return null;
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const total = (what) => days.reduce((sum, day) => sum + ((day._id > weekAgo && day[what]) || 0), 0);
    return (
        <p>
            In 7 days, {total('opened')} opened it, {total('explored')} looked around ({total('exploredAgain')} not for
            the first time), {total('dived')} dived, {total('typed')} typed an equation, {total('shared')} shared.
        </p>
    );
}

/** Every saved fractal, and which of them the dice button draws from. */
export default function Admin() {
    const [password, setPassword] = useState(null);
    const [fractals, setFractals] = useState([]);
    const [poolOnly, setPoolOnly] = useState(false);
    const [page, setPage] = useState(0);
    const [problem, setProblem] = useState(null);

    const setPool = useCallback(
        async (id, wanted) => {
            try {
                await setInRandomPool(password, id, wanted);
                setFractals((all) => all.map((f) => (f.id === id ? { ...f, isInRandomPool: wanted } : f)));
                setProblem(null);
            } catch (error) {
                setProblem(complaint(error));
            }
        },
        [password],
    );
    const listed = useMemo(
        () => (poolOnly ? fractals.filter((f) => f.isInRandomPool) : fractals),
        [fractals, poolOnly],
    );
    const pages = Math.max(1, Math.ceil(listed.length / PER_PAGE));
    const shown = Math.min(page, pages - 1); // the last one may have gone

    return (
        <main className="app admin">
            {password === null ? (
                <Login
                    onEnter={(typed, all) => {
                        setPassword(typed);
                        setFractals(all);
                    }}
                />
            ) : (
                <>
                    <header>
                        <h1>Fractals</h1>
                        <Segments
                            label="Which"
                            value={poolOnly}
                            options={[
                                [false, `All ${fractals.length}`],
                                [true, 'In the random pool'],
                            ]}
                            onChange={(v) => {
                                setPoolOnly(v);
                                setPage(0);
                            }}
                        />
                        <nav aria-label="Pages">
                            <button type="button" disabled={shown === 0} onClick={() => setPage(shown - 1)}>
                                Newer
                            </button>
                            {shown + 1} of {pages}
                            <button type="button" disabled={shown === pages - 1} onClick={() => setPage(shown + 1)}>
                                Older
                            </button>
                        </nav>
                    </header>
                    <Usage password={password} />
                    {problem && <p role="alert">{problem}</p>}
                    <section>
                        {listed.slice(shown * PER_PAGE, (shown + 1) * PER_PAGE).map((fractal) => (
                            <Card key={fractal.id} fractal={fractal} onPool={setPool} />
                        ))}
                    </section>
                </>
            )}
        </main>
    );
}
