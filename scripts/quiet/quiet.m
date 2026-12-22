// Loaded into a throwaway test copy by scripts/quiet/open.sh, never into a shipped build.
//
// tao (Tauri's window library) activates the app at every launch, so `open -g` alone still
// puts a test copy in front of whatever you are doing. This turns the "come to the
// front" calls into no-ops and puts new windows behind the others.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

static void replace(Class cls, SEL sel, id block) {
    Method m = class_getInstanceMethod(cls, sel);
    if (!m) return;
    // Add an override when the method is inherited, so a superclass is never changed.
    IMP imp = imp_implementationWithBlock(block);
    if (!class_addMethod(cls, sel, imp, method_getTypeEncoding(m))) method_setImplementation(m, imp);
}

static void note(SEL sel) { NSLog(@"[quiet] held back %@", NSStringFromSelector(sel)); }

// A visible window stays where it is; a hidden one appears behind every other window.
static void showBehind(NSWindow *w, SEL sel) {
    note(sel);
    if (!w.isVisible) [w orderWindow:NSWindowBelow relativeTo:0];
}

__attribute__((constructor)) static void quiet(void) {
    @autoreleasepool {
        // Child processes must not inherit this.
        unsetenv("DYLD_INSERT_LIBRARIES");

        Class app = NSApplication.class, running = NSRunningApplication.class, win = NSWindow.class;

        SEL ignoring = @selector(activateIgnoringOtherApps:), activate = NSSelectorFromString(@"activate");
        replace(app, ignoring, ^(id s, BOOL f) { note(ignoring); });
        replace(app, activate, ^(id s) { note(activate); });

        // Also covers "Back to task", which brings another app forward.
        SEL options = @selector(activateWithOptions:);
        SEL from = NSSelectorFromString(@"activateFromApplication:options:");
        replace(running, options, ^BOOL(id s, NSUInteger o) { note(options); return YES; });
        replace(running, from, ^BOOL(id s, id a, NSUInteger o) { note(from); return YES; });

        for (NSString *name in @[ @"makeKeyAndOrderFront:", @"orderFront:" ]) {
            SEL sel = NSSelectorFromString(name);
            replace(win, sel, ^(NSWindow *w, id sender) { showBehind(w, sel); });
        }
        SEL regardless = @selector(orderFrontRegardless);
        replace(win, regardless, ^(NSWindow *w) { showBehind(w, regardless); });

        // WebKit pauses transitions in a covered window. Report it as visible, so the page
        // behaves as it does on screen.
        replace(win, @selector(occlusionState), ^NSUInteger(id s) { return NSWindowOcclusionStateVisible; });
    }
}
