import { useEffect, useRef, useState } from 'react';
import { FiCheck, FiCopy, FiShare } from 'react-icons/fi';
import { Spinner } from './parts.jsx';

const CONFIRM = 2200; // ms

/** Copying to the clipboard. `copied` is true or false just after, depending on whether it worked, and null otherwise. */
function useCopy() {
    const [copied, setCopied] = useState(null);
    useEffect(() => {
        if (copied === null) return undefined;
        const timer = setTimeout(() => setCopied(null), CONFIRM);
        return () => clearTimeout(timer);
    }, [copied]);
    const copy = (text) =>
        navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
        );
    return [copied, copy];
}

function CopyButton({ url }) {
    const [copied, copy] = useCopy();
    const icon = copied ? <FiCheck size={16} /> : <FiCopy size={16} />;
    const name = copied ? 'Copied' : 'Copy link';
    return (
        <button type="button" className="main" disabled={!url} autoFocus onClick={() => copy(url)}>
            {url ? icon : <Spinner />}
            {copied === false ? 'Copy it from above' : name}
        </button>
    );
}

/** `share` is as useSharing gives it. */
export default function Share({ share: { picture, url, problem }, onRetry, onClose }) {
    const card = useRef(null);
    useEffect(() => {
        const press = (e) => {
            // (the button that opens this closes it too)
            if (!card.current.contains(e.target) && !e.target.closest('[aria-haspopup=dialog]')) onClose();
        };
        document.addEventListener('pointerdown', press, true);
        return () => document.removeEventListener('pointerdown', press, true);
    }, [onClose]);

    return (
        <div className="chrome share" role="dialog" aria-label="Share this spot" ref={card}>
            <img src={picture} alt="" />
            {problem ? (
                <>
                    <p>The link couldn’t be made. Check your connection and try again.</p>
                    <button type="button" className="main" onClick={onRetry}>
                        Try again
                    </button>
                </>
            ) : (
                <>
                    <p>{url ? 'Whoever opens this link lands exactly here.' : 'Making a link to this exact spot…'}</p>
                    <input
                        readOnly
                        aria-label="Link"
                        value={url ? url.replace(/^https?:\/\//, '') : ''}
                        onFocus={(e) => e.target.select()}
                    />
                    <div className="row">
                        <CopyButton key={url} url={url} />
                        {url && navigator.share && (
                            <button
                                type="button"
                                onClick={() => navigator.share({ title: 'JuliaScope', url }).catch(() => {})}
                            >
                                <FiShare size={16} />
                                Send
                            </button>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
