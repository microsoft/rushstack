import { Lib1Namespace as DirectExternalExport } from 'api-extractor-lib1-test';
import type { Lib1GenericType } from 'api-extractor-lib1-test';
import type { Lib1Interface } from 'api-extractor-lib1-test';
import { Lib2Class } from 'api-extractor-lib2-test';
import { Lib3Class } from 'api-extractor-lib3-test';
import type { Lib4Enum } from 'api-extractor-lib4-test';

export { DirectExternalExport }

export declare namespace exportedNamespace {
    export {
        Lib3Class as NestedExternalExport
    }
}

/* Excluded from this release type: _internalFunction */

/* Excluded from this release type: Lib1Interface */

/* Excluded from this release type: Lib2Interface */

/* Excluded declaration from this release type: overloaded */

/** @public */
export declare function overloaded(value: string): string;

/**
 * Imports must be retained for emitted references, not according to the imported symbol's release tag.
 * @public
 */
export declare interface PublicApi {
    /* Excluded from this release type: _internalNamed */
    /* Excluded from this release type: _internalDefault */
    /* Excluded from this release type: alphaNamespace */
    /** @beta */
    betaGeneric: Lib1GenericType<number, string>;
    /** @public */
    publicLessVisible: Lib1Interface;
    /** @public */
    importType: Lib2Class;
    options: UnexportedOptions;
}

/** @public */
declare interface UnexportedOptions {
    mode: Lib4Enum;
}

export { }
