// La langue des dates affichées, sans rien d'autre : utilisable partout, même hors de l'écran (tests compris).
let cur = 'fr-FR';
export const dateLocale = () => cur;
export const setDateLocale = (l: string) => { cur = l; };
