export declare function parseNvmList(text: string): string[];
/** FNM uses the same `vX` row shape as nvm, optionally with a default marker. */
export declare function parseFnmList(text: string): string[];
/** Parse `volta list node` output into plain versions. */
export declare function parseVoltaList(text: string): string[];
/** Strip a leading `v` from a Volta image directory name. */
export declare function parseVersionName(name: string): string | undefined;
/** Parse `nvm root` output into an absolute directory. */
export declare function parseNvmRoot(text: string): string | undefined;
/** Parse `nvm ls-remote` output into plain versions. */
export declare function parseNvmRemote(text: string): string[];
/** Parse `pyenv versions --bare --skip-aliases`. */
export declare function parsePyenvVersions(text: string): string[];
/** Parse `pyenv install -l`, dropping the heading and helper aliases. */
export declare function parsePyenvRemote(text: string): string[];
/** Parse `rustup toolchain list` into toolchain names. */
export declare function parseRustupToolchains(text: string): string[];
/** Pick the concrete toolchain name for a requested version. */
export declare function resolveToolchain(installed: string[], version: string): string;
/** Strip ANSI color from manager output before parsing tables. */
export declare function stripAnsi(text: string): string;
/** Parse `sdk list java` rows into SDKMAN candidate ids. */
export declare function parseSdkmanRemote(text: string): string[];
/** Normalize installed SDKMAN candidate directory names. */
export declare function parseSdkmanInstalled(names: string[]): string[];
/** Parse `gvm listall` / `gvm list` rows into plain Go versions. */
export declare function parseGvmRemote(text: string): string[];
