import { z } from 'zod';

const clippedString = (limit: number) => z.string().transform(value => value.slice(0, limit));
const spotlightStyle = clippedString(160).optional();
const spotlightElement = z.strictObject({
    tag: clippedString(40),
    text: clippedString(260),
    x: z.number().optional(),
    y: z.number().optional(),
    w: z.number().optional(),
    h: z.number().optional(),
    bg: spotlightStyle,
    color: spotlightStyle,
    fontSize: spotlightStyle,
    fontWeight: spotlightStyle,
    fontFamily: clippedString(120).optional(),
    borderRadius: spotlightStyle,
    borderColor: spotlightStyle,
    padding: spotlightStyle,
    selector: clippedString(360).optional()
}).nullish();
export const compareRefs = {
    baseRef: z.string().trim().min(1),
    targetRef: z.string().trim().min(1)
};
export const spotlightRoute = z.string().trim().min(1).transform(value => value.slice(0, 2048)).default('/');
export const spotlightItem = {
    spotId: z.number().int().positive(),
    kind: z.enum(['added', 'removed', 'changed', 'style']),
    label: clippedString(200),
    elementA: spotlightElement,
    elementB: spotlightElement
};
export const spotlightSpots = z.array(z.strictObject(spotlightItem))
    .refine(spots => new Set(spots.map(spot => spot.spotId)).size === spots.length);
