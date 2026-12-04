package vn.edu.tdtu.phlbanking.ui.customer;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.fragment.app.Fragment;
import androidx.fragment.app.FragmentTransaction;
import vn.edu.tdtu.phlbanking.R;
import vn.edu.tdtu.phlbanking.databinding.ActivityCustomerMainBinding;
import vn.edu.tdtu.phlbanking.ui.common.BankNotificationHelper;
import vn.edu.tdtu.phlbanking.ui.common.MotionHelper;

public class CustomerMainActivity extends AppCompatActivity {

    private static final long NOTIFICATION_POLL_INTERVAL_MS = 5000L;

    private ActivityCustomerMainBinding binding;
    private Fragment requestedTabFragment;
    private final Handler notificationHandler = new Handler(Looper.getMainLooper());
    private final Runnable notificationPollRunnable = new Runnable() {
        @Override
        public void run() {
            BankNotificationHelper.syncAndShowNewNotifications(CustomerMainActivity.this);
            notificationHandler.postDelayed(this, NOTIFICATION_POLL_INTERVAL_MS);
        }
    };

    private final ActivityResultLauncher<String> notificationPermissionLauncher =
        registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            granted -> {
                if (Boolean.TRUE.equals(granted)) {
                    BankNotificationHelper.syncAndShowNewNotifications(this);
                }
            }
        );

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        binding = ActivityCustomerMainBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        binding.customerBottomNav.setOnItemSelectedListener(item -> {
            int id = item.getItemId();
            if (id == R.id.tab_cust_home) {
                swapFragment(new CustomerHomeFragment());
                MotionHelper.animateTabSelection(binding.customerBottomNav);
                return true;
            } else if (id == R.id.tab_cust_accounts) {
                swapFragment(requestedTabFragment != null ? requestedTabFragment : new CustomerAccountsFragment());
                MotionHelper.animateTabSelection(binding.customerBottomNav);
                return true;
            } else if (id == R.id.tab_cust_utilities) {
                swapFragment(requestedTabFragment != null ? requestedTabFragment : new CustomerUtilitiesFragment());
                MotionHelper.animateTabSelection(binding.customerBottomNav);
                return true;
            } else if (id == R.id.tab_cust_explore) {
                swapFragment(new CustomerExploreFragment());
                MotionHelper.animateTabSelection(binding.customerBottomNav);
                return true;
            } else if (id == R.id.tab_cust_profile) {
                swapFragment(new CustomerProfileFragment());
                MotionHelper.animateTabSelection(binding.customerBottomNav);
                return true;
            }
            return false;
        });
        binding.customerBottomNav.setOnItemReselectedListener(item -> {
            // Avoid recreating the active tab fragment on re-tap.
        });

        if (savedInstanceState == null) {
            swapFragment(new CustomerHomeFragment());
        }

        BankNotificationHelper.ensureChannel(this);
        requestNotificationPermissionIfNeeded();
        handleNotificationIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleNotificationIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        notificationHandler.removeCallbacks(notificationPollRunnable);
        notificationHandler.post(notificationPollRunnable);
    }

    @Override
    protected void onPause() {
        super.onPause();
        notificationHandler.removeCallbacks(notificationPollRunnable);
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !BankNotificationHelper.hasNotificationPermission(this)) {
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
        }
    }

    private void handleNotificationIntent(Intent intent) {
        if (intent != null && intent.getBooleanExtra(BankNotificationHelper.EXTRA_OPEN_NOTIFICATIONS, false)) {
            selectTab(R.id.tab_cust_profile);
        }
    }

    public void selectTab(int tabId) {
        binding.customerBottomNav.setSelectedItemId(tabId);
    }

    public void openAccounts(CustomerAccountsFragment.Section section) {
        selectTab(R.id.tab_cust_accounts, CustomerAccountsFragment.newInstance(section));
    }

    public void openUtilities(CustomerUtilitiesFragment.Mode mode) {
        selectTab(R.id.tab_cust_utilities, CustomerUtilitiesFragment.newInstance(mode));
    }

    private void selectTab(int tabId, Fragment fragment) {
        if (binding.customerBottomNav.getSelectedItemId() == tabId) {
            swapFragment(fragment);
            return;
        }
        // Let the normal selection listener perform the transaction and update the selected tab.
        requestedTabFragment = fragment;
        try {
            selectTab(tabId);
        } finally {
            requestedTabFragment = null;
        }
    }

    private void swapFragment(Fragment fragment) {
        FragmentTransaction tx = getSupportFragmentManager().beginTransaction();
        if (getSupportFragmentManager().findFragmentById(R.id.customerFragmentHost) != null) {
            MotionHelper.applyFragmentTransition(tx);
        }
        tx.replace(R.id.customerFragmentHost, fragment).commit();
    }
}
