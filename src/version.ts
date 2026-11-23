declare const __ARK_VERSION__: string;

export const VERSION = typeof __ARK_VERSION__ === 'undefined' ? '0.0.0-dev' : __ARK_VERSION__;
