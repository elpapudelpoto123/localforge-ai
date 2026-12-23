#include "service.hpp"
#include "assets.hpp"
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <os/proc.h>

using namespace lf;

static NSString *ns(const S &s) { return [NSString stringWithUTF8String:s.c_str()]; }
static Path pathOf(NSURL *u) { return Path(u.fileSystemRepresentation); }
static NSURL *fileUrl(Path p) { return [NSURL fileURLWithPath:ns(p.u8string())]; }
static uint64_t availableRam() { return os_proc_available_memory(); }

static void downloadFile(S url, Path dst) {
    @autoreleasepool {
        NSURL *source = [NSURL URLWithString:ns(url)];
        require(source && [source.scheme.lowercaseString isEqualToString:@"https"],
                "Enlace HTTPS inválido");
        __block NSString *failure = nil;
        auto done = dispatch_semaphore_create(0);
        NSURLSessionConfiguration *configuration =
            [NSURLSessionConfiguration ephemeralSessionConfiguration];
        configuration.timeoutIntervalForRequest = 90;
        NSURLSession *session = [NSURLSession sessionWithConfiguration:configuration];
        NSURLSessionDownloadTask *task =
            [session downloadTaskWithURL:source
                       completionHandler:^(NSURL *tmp, NSURLResponse *response, NSError *error) {
                         NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
                         if (error)
                             failure = error.localizedDescription;
                         else if (http.statusCode != 200 ||
                                  ![http.URL.scheme.lowercaseString isEqualToString:@"https"])
                             failure = @"La descarga HTTPS no devolvió un modelo";
                         else {
                             NSError *err = nil;
                             if (![[NSFileManager defaultManager] moveItemAtURL:tmp
                                                                          toURL:fileUrl(dst)
                                                                          error:&err])
                                 failure = err.localizedDescription;
                         }
                         dispatch_semaphore_signal(done);
                       }];
        [task resume];
        dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
        [session finishTasksAndInvalidate];
        if (failure)
            throw std::runtime_error(failure.UTF8String);
    }
}

@interface LocalController
    : UIViewController <WKScriptMessageHandler, UIDocumentPickerDelegate, WKNavigationDelegate>
@end
@implementation LocalController {
    WKWebView *_web;
    std::unique_ptr<Service> _service;
    Path _root;
    J _pending;
    NSMutableDictionary<NSNumber *, NSURL *> *_copies;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = UIColor.systemBackgroundColor;
    WKWebViewConfiguration *cfg = [WKWebViewConfiguration new];
    [cfg.userContentController addScriptMessageHandler:self name:@"localforge"];
    cfg.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    _web = [[WKWebView alloc] initWithFrame:CGRectZero configuration:cfg];
    _web.navigationDelegate = self;
    _web.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    _web.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:_web];
    UILayoutGuide *safe = self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [_web.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor],
        [_web.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor],
        [_web.topAnchor constraintEqualToAnchor:safe.topAnchor],
        [_web.bottomAnchor constraintEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor]
    ]];
    _copies = [NSMutableDictionary dictionary];
    _root = pathOf([[NSFileManager defaultManager] URLsForDirectory:NSApplicationSupportDirectory
                                                          inDomains:NSUserDomainMask]
                       .firstObject) /
            "LocalForge";
    auto docs = pathOf([[NSFileManager defaultManager] URLsForDirectory:NSDocumentDirectory
                                                              inDomains:NSUserDomainMask]
                           .firstObject);
    Host host{_root, true, availableRam, downloadFile, {}, docs};
    __weak LocalController *weakSelf = self;
    _service = std::make_unique<Service>(host, [weakSelf](J msg) {
        @autoreleasepool {
            NSString *js =
                ns("window.receive(" + msg.dump(-1, ' ', true, J::error_handler_t::replace) + ")");
            int request = msg.at("rid");
            bool finish = !msg.contains("event");
            dispatch_async(dispatch_get_main_queue(), ^{
              LocalController *vc = weakSelf;
              if (!vc)
                  return;
              if (finish && vc->_copies[@(request)]) {
                  [[NSFileManager defaultManager] removeItemAtURL:vc->_copies[@(request)] error:nil];
                  [vc->_copies removeObjectForKey:@(request)];
              }
              [vc->_web evaluateJavaScript:js completionHandler:nil];
            });
        }
    });
    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(background:)
                                                 name:UIApplicationDidEnterBackgroundNotification
                                               object:nil];
    [_web loadHTMLString:ns(html_source) baseURL:nil];
}
- (void)background:(NSNotification *)notification {
    if (_service)
        _service->pause();
}
- (void)webView:(WKWebView *)web
    decidePolicyForNavigationAction:(WKNavigationAction *)a
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    NSString *scheme = a.request.URL.scheme;
    decision([scheme isEqualToString:@"about"] ? WKNavigationActionPolicyAllow
                                               : WKNavigationActionPolicyCancel);
}
- (void)reply:(J)response {
    [_web evaluateJavaScript:ns("window.receive(" +
                                response.dump(-1, ' ', true, J::error_handler_t::replace) + ")")
           completionHandler:nil];
}
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
    if (!message.frameInfo.mainFrame || ![message.body isKindOfClass:NSString.class])
        return;
    J request;
    try {
        request = J::parse([(NSString *)message.body UTF8String]);
        S op = request.at("op");
        if (op == "dataset" || op == "file") {
            require(_pending.is_null(), "Selector ocupado");
            _pending = request;
            UIDocumentPickerViewController *picker =
                [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[ UTTypeData ]
                                                                            asCopy:YES];
            picker.delegate = self;
            [self presentViewController:picker animated:YES completion:nil];
        } else if (op == "export") {
            auto file = _root / "runs" / slug(request.at("uid")) / "adapter.lfa";
            require(fs::is_regular_file(file), "No se encontró el adaptador");
            UIDocumentPickerViewController *picker =
                [[UIDocumentPickerViewController alloc] initForExportingURLs:@[ fileUrl(file) ]
                                                                      asCopy:YES];
            [self presentViewController:picker animated:YES completion:nil];
            [self reply:J{{"rid", request.at("rid")}, {"value", true}}];
        } else
            _service->post(request);
    } catch (const std::exception &e) {
        if (request.is_object())
            [self reply:J{{"rid", request.value("rid", 0)}, {"error", e.what()}}];
    }
}
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)picker {
    if (!_pending.is_null())
        [self reply:J{{"rid", _pending.at("rid")}, {"value", nullptr}}];
    _pending = nullptr;
}
- (void)documentPicker:(UIDocumentPickerViewController *)picker
    didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    if (_pending.is_null())
        return;
    if (!urls.count) {
        [self documentPickerWasCancelled:picker];
        return;
    }
    int request = _pending.at("rid");
    _copies[@(request)] = urls.firstObject;
    _pending["source"] = pathOf(urls.firstObject).u8string();
    _service->post(_pending);
    _pending = nullptr;
}
@end

@interface LocalApp : UIResponder <UIApplicationDelegate>
@property(strong, nonatomic) UIWindow *window;
@end
@implementation LocalApp
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    llama_backend_init();
    self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
    self.window.rootViewController = [LocalController new];
    [self.window makeKeyAndVisible];
    return YES;
}
@end
int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass(LocalApp.class));
    }
}
