import { useMemo, useRef } from 'react';
import { readFormula } from '../../fractal.js';

/**
 * Reads a fractal's formula. What last made sense stays while a new one is being typed: `reading`
 * belongs to the `input` and `variables` returned with it, and `error` says what's wrong with the latest.
 */
export function useReading({ input, variables, legacyInput }) {
    const good = useRef({ reading: null, input, variables });
    const error = useMemo(() => {
        try {
            good.current = { reading: readFormula(input, variables, input === legacyInput), input, variables };
            return null;
        } catch (e) {
            return e;
        }
    }, [input, variables, legacyInput]);
    return { ...good.current, error };
}
