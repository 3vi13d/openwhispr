#!/usr/bin/env node

const { buildMacosSwiftBinary } = require("./lib/build-macos-swift-binary");

buildMacosSwiftBinary({
  label: "meeting-windows",
  sourceName: "macos-meeting-windows.swift",
  binaryName: "macos-meeting-windows",
  frameworks: ["AppKit"],
});
