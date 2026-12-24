import React, { useEffect, useRef, useState } from 'react';
import { FiCheck, FiCopy, FiShare } from 'react-icons/fi';
import { Spinner } from './parts.jsx';

/** share: {picture, url} or {picture, problem}, with neither while the link is being made. */
function Share({ share, anchor, onRetry, onClose }) {
    const [copied, setCopied] = useState(null), card = useRef(null), { url, problem, picture } = share;
    useEffect(() => {
        const away = (e) => { if (!card.current?.contains(e.target) && !anchor.current?.contains(e.target)) onClose(); };
        document.addEventListener('pointerdown', away, true);
        return () => document.removeEventListener('pointerdown', away, true);
    }, [onClose, anchor]);
    useEffect(() => { if (url) card.current?.querySelector('button')?.focus({ preventScroll: true }); }, [url]);
    useEffect(() => { if (copied === null) return undefined; const timer = setTimeout(() => setCopied(null), 2200); return () => clearTimeout(timer); }, [copied]);
    const copy = () => navigator.clipboard.writeText(url).then(() => setCopied(true), () => { setCopied(false); card.current?.querySelector('input')?.select(); });
    return (
        <div className="chrome share" role="dialog" aria-label="Share this spot" ref={card}>
            <img src={picture} alt="" />
            {problem ? (
                <><p>The link couldn’t be made. Check your connection and try again.</p><button type="button" className="main" onClick={onRetry}>Try again</button></>
            ) : (
                <>
                    <p>{url ? 'Whoever opens this link lands exactly here.' : 'Making a link to this exact spot…'}</p>
                    <input readOnly aria-label="Link" value={url ? url.replace(/^https?:\/\//, '') : ''} onFocus={(e) => e.target.select()} />
                    <div className="row">
                        <button type="button" className="main" disabled={!url} onClick={copy}>{!url ? <Spinner /> : copied ? <FiCheck size={16} /> : <FiCopy size={16} />}{copied ? 'Copied' : copied === false ? 'Press Ctrl+C' : 'Copy link'}</button>
                        {url && navigator.share && <button type="button" onClick={() => navigator.share({ title: 'JuliaScope', url }).catch(() => {})}><FiShare size={16} />Send</button>}
                    </div>
                </>
            )}
        </div>
    );
}

export default Share;
