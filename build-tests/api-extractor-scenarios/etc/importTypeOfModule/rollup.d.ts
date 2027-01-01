declare namespace helpers {
    export {
        load,
        IOptions
    }
}

/** @public */
export declare const helpersPromise: Promise<typeof helpers>;

/** @public */
declare interface IOptions {
    name: string;
}

/** @public */
declare function load(options: IOptions): void;

/** @public */
export declare const loadPromise: Promise<typeof load>;

export { }
