/** esbuild 在内存构建时把 CSS 抽取为 /main.css；tsc 只需接受副作用导入。 */
declare module '*.css';
