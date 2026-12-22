// 程序坞插件：MailAgent 没在运行时，由程序坞加载它来画用户选的图标。
// 应用运行时的图标由主进程的 app_icon.ts 设置；两个常量和那边一致。

#import <Cocoa/Cocoa.h>

static NSString *const kDefaultsKey = @"appIcon";
static NSString *const kChangedNotification = @"ink.chenge.mailagent.appIconChanged";

@interface MailAgentDockTilePlugin : NSObject <NSDockTilePlugIn>
@property(nonatomic, strong) NSDockTile *tile;
@end

@implementation MailAgentDockTilePlugin

- (void)setDockTile:(NSDockTile *)dockTile {
  NSDistributedNotificationCenter *center = [NSDistributedNotificationCenter defaultCenter];
  [center removeObserver:self];
  self.tile = dockTile;
  if (dockTile == nil) return;
  [center addObserver:self
             selector:@selector(iconChanged:)
                 name:kChangedNotification
               object:nil
   suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
  [self redraw];
}

- (void)iconChanged:(NSNotification *)notification {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self redraw];
  });
}

- (void)redraw {
  // <应用>.app/Contents/PlugIns/<插件>
  NSURL *pluginURL = [NSBundle bundleForClass:[self class]].bundleURL;
  NSURL *appURL = pluginURL.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent.URLByDeletingLastPathComponent;
  NSBundle *app = [NSBundle bundleWithURL:appURL];

  NSImage *image = nil;
  if (app.bundleIdentifier != nil) {
    CFStringRef domain = (__bridge CFStringRef)app.bundleIdentifier;
    CFPreferencesAppSynchronize(domain);
    id icon = CFBridgingRelease(CFPreferencesCopyAppValue((__bridge CFStringRef)kDefaultsKey, domain));
    if ([icon isKindOfClass:[NSString class]]) {
      NSString *path = [app pathForResource:icon ofType:@"png" inDirectory:@"app-icons"];
      if (path != nil) image = [[NSImage alloc] initWithContentsOfFile:path];
    }
  }
  // 没选过，或图标已不在安装包里：画回安装包自带的图标。
  self.tile.contentView = image != nil ? [NSImageView imageViewWithImage:image] : nil;
  [self.tile display];
}

@end
