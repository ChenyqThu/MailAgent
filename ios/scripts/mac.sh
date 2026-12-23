#!/bin/zsh
# 把 App 编成一个 Mac 窗口运行，不需要模拟器和手机。参数原样传给 App，见 MailAgent/App/Bench.swift。
# 例：ios/scripts/mac.sh -demo YES -open teams/1
set -e
root=${0:A:h:h}; out=$root/build/mac/MailAgent.app/Contents; sdk=$(xcrun --sdk macosx --show-sdk-path)
os=$(sw_vers -productVersion | cut -d. -f1).0
cd $root/MailAgent
mkdir -p $out/MacOS $out/Resources
xcrun swiftc -D DEBUG -swift-version 6 -default-isolation MainActor \
  -enable-upcoming-feature NonisolatedNonsendingByDefault -enable-upcoming-feature InferIsolatedConformances \
  -module-name MailAgent -sdk $sdk -target arm64-apple-ios$os-macabi \
  -Fsystem $sdk/System/iOSSupport/System/Library/Frameworks -I $sdk/System/iOSSupport/usr/lib/swift -L $sdk/System/iOSSupport/usr/lib/swift \
  -o $out/MacOS/MailAgent App/*.swift Core/*.swift Demo/*.swift UI/*.swift
cp Demo/demo.json $out/Resources/
xcrun actool Assets.xcassets --compile $out/Resources --platform macosx --ui-framework-family uikit --target-device ipad --minimum-deployment-target $os > /dev/null
host=$(sed -n 's/^MA_SERVER_HOST *= *//p' $root/Local.xcconfig 2>/dev/null || true)
sed -e 's/$(PRODUCT_MODULE_NAME)/MailAgent/;s/$(EXECUTABLE_NAME)/MailAgent/;s/$(PRODUCT_NAME)/MailAgent/;s/$(PRODUCT_BUNDLE_PACKAGE_TYPE)/APPL/' \
  -e "s/\$(PRODUCT_BUNDLE_IDENTIFIER)/ink.chenge.mailagent.ios.mac/;s/\$(MA_SERVER_HOST)/$host/;s/\$([A-Z_]*)/1/" Info.plist > $out/Info.plist
plutil -replace UIDeviceFamily -json '[2]' $out/Info.plist
plutil -replace LSMinimumSystemVersion -string $os $out/Info.plist
codesign -f -s - $root/build/mac/MailAgent.app 2> /dev/null
exec $out/MacOS/MailAgent "$@"
