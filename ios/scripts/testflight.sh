#!/bin/zsh
# 打正式包并上传到 TestFlight，只给内部测试用。要先在 Xcode 里登录苹果账号，并在 App Store Connect 里建好 App。
# 编译的中间文件传完就删，只留下带符号的归档，用来看崩溃位置。
set -e
root=${0:A:h:h}; work=$root/build/testflight; archive=$root/build/MailAgent.xcarchive
cd $root; mkdir -p $work
xcodebuild -quiet -project MailAgent.xcodeproj -scheme MailAgent -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath $work/dd -clonedSourcePackagesDirPath build/packages COMPILER_INDEX_STORE_ENABLE=NO -archivePath $archive archive
plutil -create xml1 $work/options.plist
plutil -insert method -string app-store-connect $work/options.plist
plutil -insert destination -string upload $work/options.plist
plutil -insert testFlightInternalTestingOnly -bool YES $work/options.plist
xcodebuild -exportArchive -archivePath $archive -exportOptionsPlist $work/options.plist -exportPath $work/out -allowProvisioningUpdates
rm -rf $work
