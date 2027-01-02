/** Shell scripts are bundled as text (esbuild loader `.sh: 'text'` in scripts/build.mjs and the build:test script). */
declare module '*.sh' {
	const text: string;
	export default text;
}

/** Python scripts, bundled the same way. */
declare module '*.py' {
	const text: string;
	export default text;
}
