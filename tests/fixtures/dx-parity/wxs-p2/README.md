# WXS P2 DevTools probe

Open the archive's `dist/` directory as a mini-program project. The source used to build it is in `src/`. To rebuild using this P2 version of the compiler:

```sh
fuckmp build --input ./src --output ./dist --app-id touristappid --clean
```

- The page should show **Page 12**, **Child 24**, and **Grand 36**, in that order. The child and grandchild are both expanded into the page WXML; all three SFCs call a module named `fmt` in source.
- Each level has an inline WXS block authored without trailing semicolons; inspect the page WXML to see the compiler add the missing separators.
- Tap **Grand 36**. The text below it should change from **Waiting for WXS** to **WXS called the page**. The native WXS tap handler calls the page's logic-layer method.
- Drag across **Grand 36**. The background of that view should turn yellow without a logic-layer `setData` for the drag. The probe uses the native CSS key `'background-color'`, not `backgroundColor`. The WXML also passes the value to the WXS `change:prop` handler.
